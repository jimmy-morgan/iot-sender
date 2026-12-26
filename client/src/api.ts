import type {
  ApiStatus,
  AppConfig,
  BurstResponse,
  FormInput,
  JobStatus,
  PipelineHealth,
  Quarantined,
  Reading,
  SampleRow,
  SendResponse,
  SendResult,
  TripInput,
  TripResponse,
} from '../../src/api-types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Every problem the server listed, such as each invalid trip field. */
    readonly problems: string[] = [message],
  ) {
    super(message);
  }
}

const UNAVAILABLE_EVENT = 'api-unavailable';

/**
 * Network errors, 503 and 504 mean the API (or the sender in front of it) isn't answering; the status chip rechecks.
 * A 502 is left out: the sender answers 502 for any API error, a broken database included, while /ready is fine.
 */
export function reportUnavailable(): void {
  window.dispatchEvent(new Event(UNAVAILABLE_EVENT));
}

export function onUnavailable(listener: () => void): () => void {
  window.addEventListener(UNAVAILABLE_EVENT, listener);
  return () => window.removeEventListener(UNAVAILABLE_EVENT, listener);
}

/** A send the sender's server made: a failed request or a 503 from the webhook means the API isn't answering. */
export function noteSendResult(result: SendResult): void {
  if (result.outcome === 'failed' || result.status === 503) reportUnavailable();
}

const GATEWAY_STATUSES = new Set([503, 504]);

// Same-origin requests carry the Basic credentials the browser already holds, and the API key stays on the server.
async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (!signal?.aborted) reportUnavailable();
    throw err;
  }
  const data = (await response.json().catch(() => null)) as (T & { error?: string; errors?: string[] }) | null;
  if (!response.ok) {
    if (GATEWAY_STATUSES.has(response.status)) reportUnavailable();
    const problems = data?.errors ?? [data?.error ?? `${response.status} ${response.statusText}`];
    throw new ApiError(response.status, problems.join('; '), problems);
  }
  return data as T;
}

export const api = {
  config: () => request<AppConfig>('GET', '/api/config'),
  status: () => request<ApiStatus>('GET', '/api/status'),
  pipeline: () => request<PipelineHealth>('GET', '/api/pipeline'),
  send: (values: FormInput, preset: string) => request<SendResponse>('POST', '/api/send', { values, preset }),
  resend: (body: string) => request<SendResponse>('POST', '/api/resend', { body }),
  job: (jobId: string, signal?: AbortSignal) =>
    request<JobStatus>('GET', `/api/jobs/${encodeURIComponent(jobId)}`, undefined, signal),
  reading: (uuid: string, signal?: AbortSignal) =>
    request<Reading>('GET', `/api/readings/${encodeURIComponent(uuid)}`, undefined, signal),
  readings: () => request<{ readings: Reading[] }>('GET', '/api/readings'),
  quarantine: () => request<{ quarantined: Quarantined[] }>('GET', '/api/quarantine'),
  quarantined: (uuid: string) => request<Quarantined>('GET', `/api/quarantine/${encodeURIComponent(uuid)}`),
  replay: (uuid: string) => request<{ result: SendResult }>('POST', `/api/quarantine/${encodeURIComponent(uuid)}/replay`, {}),
  samples: () => request<{ rows: SampleRow[] }>('POST', '/api/samples', {}),
  trip: (values: TripInput) => request<TripResponse>('POST', '/api/trip', values),
  burst: (count: string) => request<BurstResponse>('POST', '/api/burst', { count }),
};

export function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
