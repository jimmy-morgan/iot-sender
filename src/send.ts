import type { Config } from './config.js';
import type { Sample } from './payloads.js';

export type Outcome = 'accepted' | 'rate_limited' | 'rejected' | 'failed';

export interface SendResult {
  name: string;
  outcome: Outcome;
  status?: number;
  jobId?: string;
  detail?: string;
  durationMs: number;
}

const WEBHOOK_PATH = '/api/webhook/tive';

async function readError(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => undefined);
  const error = (body as { error?: unknown } | undefined)?.error;
  return typeof error === 'string' ? error : response.statusText;
}

function failureDetail(err: unknown, timeoutMs: number): string {
  if (err instanceof Error && err.name === 'TimeoutError') return `timeout after ${timeoutMs} ms`;
  if (!(err instanceof Error)) return String(err);
  return err.cause instanceof Error ? `${err.message}: ${err.cause.message}` : err.message;
}

/** Posts one payload and classifies the outcome; never throws. */
export async function sendPayload({ name, payload }: Sample, config: Config): Promise<SendResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  try {
    const response = await fetch(new URL(WEBHOOK_PATH, config.API_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': config.TIVE_API_KEY },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(config.REQUEST_TIMEOUT_MS),
    });
    const { status } = response;
    if (status === 202) {
      const body = (await response.json()) as { job_id?: string };
      return { name, outcome: 'accepted', status, jobId: body.job_id, durationMs: elapsed() };
    }
    if (status === 429) {
      await response.body?.cancel();
      const retryAfter = response.headers.get('retry-after') ?? 'unknown';
      return { name, outcome: 'rate_limited', status, detail: `Retry-After: ${retryAfter}`, durationMs: elapsed() };
    }
    return { name, outcome: 'rejected', status, detail: await readError(response), durationMs: elapsed() };
  } catch (err) {
    return { name, outcome: 'failed', detail: failureDetail(err, config.REQUEST_TIMEOUT_MS), durationMs: elapsed() };
  }
}
