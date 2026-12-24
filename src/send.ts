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
export function webhookUrl(apiUrl: string): URL {
  return new URL('api/webhook/tive', apiUrl.endsWith('/') ? apiUrl : `${apiUrl}/`);
}

// Reading the body can still time out or lose the connection; only a complete non-JSON body falls back.
async function readError(response: Response): Promise<string> {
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

function failureDetail(err: unknown, timeoutMs: number): string {
  if (err instanceof Error && err.name === 'TimeoutError') return `timeout after ${timeoutMs} ms`;
  if (!(err instanceof Error)) return String(err);
  return err.cause instanceof Error ? `${err.message}: ${err.cause.message}` : err.message;
}

/** Posts one payload and classifies the outcome; never throws. */
export async function sendPayload(payload: unknown, config: Config): Promise<SendResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  try {
    const response = await fetch(webhookUrl(config.API_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': config.TIVE_API_KEY },
      body: JSON.stringify(payload),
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
      await response.body?.cancel();
      const retryAfter = response.headers.get('retry-after') ?? 'unknown';
      return { outcome: 'rate_limited', status, detail: `Retry-After: ${retryAfter}`, durationMs: elapsed() };
    }
    return { outcome: 'rejected', status, detail: await readError(response), durationMs: elapsed() };
  } catch (err) {
    return { outcome: 'failed', detail: failureDetail(err, config.REQUEST_TIMEOUT_MS), durationMs: elapsed() };
  }
}
