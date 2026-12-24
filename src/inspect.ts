import type { Config } from './config.js';
import { apiUrl, failureDetail, readError, retryAfter } from './send.js';

export interface JobStatus {
  job_id: string;
  state: 'waiting' | 'active' | 'completed' | 'failed';
  outcome: 'stored' | 'duplicate' | 'failed' | null;
  device_uuid?: string | null;
  reading_uuid?: string | null;
  failure_reason?: string | null;
}

export interface Reading {
  uuid: string;
  timestamp: number;
  temperature: number | null;
  latitude: number | null;
  longitude: number | null;
  location: unknown;
  device: { uuid: string; imei: string; name: string };
  payloads: { paxafe_sensor: unknown; paxafe_location: unknown } | null;
}

export type InspectResult<T> = { ok: true; data: T } | { ok: false; detail: string };

export interface InspectClient {
  getJob(jobId: string): Promise<InspectResult<JobStatus>>;
  getReading(uuid: string): Promise<InspectResult<Reading>>;
  listReadings(limit: number): Promise<InspectResult<{ readings: Reading[] }>>;
}

export const JOB_ID_PATTERN = /^tive-[0-9a-f]{64}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const POLL_INTERVAL_MS = 300;
const POLL_LIMIT_MS = 3000;

/** Calls the API's read-only inspection endpoints with the sender's key; never throws. */
export function createInspectClient(config: Config): InspectClient {
  async function get<T>(path: string): Promise<InspectResult<T>> {
    try {
      const response = await fetch(apiUrl(config.API_URL, path), {
        headers: { 'x-api-key': config.TIVE_API_KEY },
        // fetch would replay x-api-key to whatever origin a redirect names.
        redirect: 'error',
        signal: AbortSignal.timeout(config.REQUEST_TIMEOUT_MS),
      });
      if (response.status === 200) return { ok: true, data: (await response.json()) as T };
      if (response.status === 429) return { ok: false, detail: `rate_limited, ${await retryAfter(response)}` };
      return { ok: false, detail: `${response.status} ${await readError(response)}` };
    } catch (err) {
      return { ok: false, detail: failureDetail(err, config.REQUEST_TIMEOUT_MS) };
    }
  }

  // The IDs come from API answers or the page, so they are checked before they become part of a URL path.
  return {
    getJob: async (jobId) =>
      JOB_ID_PATTERN.test(jobId) ? get(`api/jobs/${jobId}`) : { ok: false, detail: 'invalid job id' },
    getReading: async (uuid) =>
      UUID_PATTERN.test(uuid) ? get(`api/readings/${uuid}`) : { ok: false, detail: 'invalid reading uuid' },
    listReadings: (limit) => get(`api/readings?limit=${limit}`),
  };
}

export interface WaitDeps {
  getJob: InspectClient['getJob'];
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** Polls the job until it finishes, a request fails, or about 3 seconds have passed; returns the last answer. */
export async function waitForJob(jobId: string, { getJob, sleep, now }: WaitDeps): Promise<InspectResult<JobStatus>> {
  const started = now();
  for (;;) {
    const result = await getJob(jobId);
    if (!result.ok || result.data.state === 'completed' || result.data.state === 'failed') return result;
    if (now() - started >= POLL_LIMIT_MS) return result;
    await sleep(POLL_INTERVAL_MS);
  }
}
