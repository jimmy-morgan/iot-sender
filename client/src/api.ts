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

// Same-origin requests carry the Basic credentials the browser already holds, and the API key stays on the server.
async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const data = (await response.json().catch(() => null)) as (T & { error?: string; errors?: string[] }) | null;
  if (!response.ok) {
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
