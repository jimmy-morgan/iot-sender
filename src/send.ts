import type { Config } from './config.js';

export type Outcome = 'accepted' | 'rate_limited' | 'rejected' | 'failed';

export interface SendResult {
  outcome: Outcome;
  status?: number;
  jobId?: string;
  detail?: string;
  /** On a 400 from the webhook: whether the API says it kept the body in its quarantine. */
  quarantined?: boolean;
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
async function readErrorBody(response: Response): Promise<{ detail: string; quarantined?: boolean }> {
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { detail: response.statusText };
  }
  const { error, message, quarantined } = (body ?? {}) as { error?: unknown; message?: unknown; quarantined?: unknown };
  const kept = typeof quarantined === 'boolean' ? { quarantined } : {};
  if (typeof error !== 'string') return { detail: response.statusText, ...kept };
  return { detail: typeof message === 'string' ? `${error}: ${message}` : error, ...kept };
}

export async function readError(response: Response): Promise<string> {
  return (await readErrorBody(response)).detail;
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
export const BATCH_STOPPED = 'not finished: stopped at the batch limit';

/** `stop` cancels the request early (a batch past its deadline); the per-request timeout applies either way. */
export async function postJson(url: URL, body: string | undefined, config: Config, stop?: AbortSignal): Promise<SendResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const headers: Record<string, string> = { 'x-api-key': config.API_KEY };
  // A JSON content type with an empty body is a 400 on Fastify, so a bodiless POST sends none.
  if (body !== undefined) headers['content-type'] = 'application/json';
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body,
      // fetch would replay x-api-key to whatever origin a redirect names.
      redirect: 'error',
      signal: stop
        ? AbortSignal.any([AbortSignal.timeout(config.REQUEST_TIMEOUT_MS), stop])
        : AbortSignal.timeout(config.REQUEST_TIMEOUT_MS),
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
    return { outcome: 'rejected', status, ...(await readErrorBody(response)), durationMs: elapsed() };
  } catch (err) {
    const detail = stop?.aborted ? BATCH_STOPPED : failureDetail(err, config.REQUEST_TIMEOUT_MS);
    return { outcome: 'failed', detail, durationMs: elapsed() };
  }
}

export function sendPayload(body: string, config: Config, stop?: AbortSignal): Promise<SendResult> {
  return postJson(webhookUrl(config.API_URL), body, config, stop);
}
