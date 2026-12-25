import type { Config } from './config.js';
import { apiUrl, failureDetail, postJson, readError, retryAfter, type SendResult } from './send.js';

export interface JobStatus {
  job_id: string;
  state: 'waiting' | 'active' | 'completed' | 'failed';
  /** `duplicate` and `conflict` carry the `reading_uuid` of the reading already stored. */
  outcome: 'stored' | 'duplicate' | 'conflict' | 'failed' | null;
  device_uuid?: string | null;
  reading_uuid?: string | null;
  failure_reason?: string | null;
}

export interface Reading {
  uuid: string;
  timestamp: number;
  temperature: number | null;
  // Optional so an API that predates them still renders.
  probe_temperature?: number | null;
  account_id?: number | null;
  shipment_id?: string | null;
  quality_flags?: string[];
  latitude: number | null;
  longitude: number | null;
  location: unknown;
  device: { uuid: string; imei: string; name: string };
  payloads: { paxafe_sensor: unknown; paxafe_location: unknown } | null;
}

export interface Quarantined {
  uuid: string;
  stage: 'validation' | 'transform' | 'conflict';
  reason: string;
  device_imei: string | null;
  entry_time_epoch: number | null;
  receive_count: number;
  first_received_at: string | null;
  last_received_at: string | null;
  replayed_at: string | null;
  replay_job_id: string | null;
  body: unknown;
}

export type InspectResult<T> = { ok: true; data: T } | { ok: false; detail: string };

export interface InspectClient {
  getJob(jobId: string): Promise<InspectResult<JobStatus>>;
  getReading(uuid: string): Promise<InspectResult<Reading>>;
  listReadings(limit: number): Promise<InspectResult<{ readings: Reading[] }>>;
  listShipmentReadings(shipmentId: string, limit: number): Promise<InspectResult<{ readings: Reading[] }>>;
  listQuarantine(limit: number): Promise<InspectResult<{ quarantined: Quarantined[] }>>;
  getQuarantined(uuid: string): Promise<InspectResult<Quarantined>>;
  /** 202 is `accepted` with the replay's job ID; 400 (still invalid), 404 and 409 (a conflict) are `rejected`. */
  replayQuarantined(uuid: string): Promise<SendResult>;
}

export const JOB_ID_PATTERN = /^tive-[0-9a-f]{64}$/;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    listShipmentReadings: (shipmentId, limit) =>
      get(`api/shipments/${encodeURIComponent(shipmentId)}/readings?limit=${limit}`),
    listQuarantine: (limit) => get(`api/quarantine?limit=${limit}`),
    getQuarantined: async (uuid) =>
      UUID_PATTERN.test(uuid) ? get(`api/quarantine/${uuid}`) : { ok: false, detail: 'invalid quarantine uuid' },
    replayQuarantined: async (uuid) =>
      UUID_PATTERN.test(uuid)
        ? postJson(apiUrl(config.API_URL, `api/quarantine/${uuid}/replay`), undefined, config)
        : { outcome: 'rejected', detail: 'invalid quarantine uuid', durationMs: 0 },
  };
}

export interface WaitDeps {
  getJob: InspectClient['getJob'];
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** When to stop, read on every poll so several jobs can share a limit set later. Defaults to 3 s from the start. */
  deadline?: () => number;
}

/** Polls the job until it finishes, a request fails, or the deadline passes; returns the last answer. */
export async function waitForJob(
  jobId: string,
  { getJob, sleep, now, deadline }: WaitDeps,
): Promise<InspectResult<JobStatus>> {
  const started = now();
  const until = deadline ?? (() => started + POLL_LIMIT_MS);
  for (;;) {
    const result = await getJob(jobId);
    if (!result.ok || result.data.state === 'completed' || result.data.state === 'failed') return result;
    if (now() >= until()) return result;
    await sleep(POLL_INTERVAL_MS);
  }
}
