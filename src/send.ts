import type { Config } from './config.js';

export type Outcome = 'accepted' | 'rate_limited' | 'rejected' | 'failed';

export interface SendResult {
  outcome: Outcome;
  status?: number;
  jobId?: string;
  detail?: string;
  durationMs: number;
}

/** Relative to API_URL with a trailing slash, so a path prefix in API_URL is kept. */
export function apiUrl(base: string, path: string): URL {
  return new URL(path, base.endsWith('/') ? base : `${base}/`);
}

export function webhookUrl(base: string): URL {
  return apiUrl(base, 'api/webhook/tive');
}

// Reading the body can still time out or lose the connection; only a complete non-JSON body falls back.
export async function readError(response: Response): Promise<string> {
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return response.statusText;
  }
  const { error, message } = (body ?? {}) as { error?: unknown; message?: unknown };
  if (typeof error !== 'string') return response.statusText;
  return typeof message === 'string' ? `${error}: ${message}` : error;
}

export function failureDetail(err: unknown, timeoutMs: number): string {
  if (err instanceof Error && err.name === 'TimeoutError') return `timeout after ${timeoutMs} ms`;
  if (!(err instanceof Error)) return String(err);
  return err.cause instanceof Error ? `${err.message}: ${err.cause.message}` : err.message;
}

export async function retryAfter(response: Response): Promise<string> {
  await response.body?.cancel();
  return `Retry-After: ${response.headers.get('retry-after') ?? 'unknown'}`;
}

/** Posts the JSON text exactly as given (or no body) and classifies the outcome; never throws. */
export async function postJson(url: URL, body: string | undefined, config: Config): Promise<SendResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const headers: Record<string, string> = { 'x-api-key': config.TIVE_API_KEY };
  // A JSON content type with an empty body is a 400 on Fastify, so a bodiless POST sends none.
  if (body !== undefined) headers['content-type'] = 'application/json';
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body,
      // fetch would replay x-api-key to whatever origin a redirect names.
      redirect: 'error',
      signal: AbortSignal.timeout(config.REQUEST_TIMEOUT_MS),
    });
    const { status } = response;
    if (status === 202) {
      const jobId = ((await response.json()) as { job_id?: unknown } | null)?.job_id;
      if (typeof jobId !== 'string' || jobId === '') {
        return { outcome: 'failed', detail: 'invalid response: job_id is not a string', durationMs: elapsed() };
      }
      return { outcome: 'accepted', status, jobId, durationMs: elapsed() };
    }
    if (status === 429) {
      return { outcome: 'rate_limited', status, detail: await retryAfter(response), durationMs: elapsed() };
    }
    return { outcome: 'rejected', status, detail: await readError(response), durationMs: elapsed() };
  } catch (err) {
    return { outcome: 'failed', detail: failureDetail(err, config.REQUEST_TIMEOUT_MS), durationMs: elapsed() };
  }
}

export function sendPayload(body: string, config: Config): Promise<SendResult> {
  return postJson(webhookUrl(config.API_URL), body, config);
}
