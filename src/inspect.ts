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
  stage: 'validation' | 'transform' | 'conflict' | 'dead_letter';
  reason: string;
  device_imei: string | null;
  entry_time_epoch: number | null;
  receive_count: number;
  first_received_at: string | null;
  last_received_at: string | null;
  replayed_at: string | null;
  replay_job_id: string | null;
  body_altered?: 'sanitized' | 'truncated' | null;
  /** Only on the one-entry route: the list leaves bodies out, since one can be up to 1 MB. */
  body?: unknown;
}

export interface PipelineHealth {
  status: 'operational' | 'degraded' | 'down';
  components: {
    api: 'accepting' | 'not_accepting';
    valkey: 'connected' | 'unreachable';
    postgres: 'connected' | 'unreachable';
    worker: 'running' | 'stale' | 'unknown';
    worker_last_seen_at: string | null;
  };
  counts: Partial<Record<'received' | 'rejected' | 'stored' | 'duplicate' | 'conflict' | 'dead_letter', number>>;
  counted_since: string | null;
  stored_total: number | null;
  quarantined_total: number | null;
  queue: { waiting: number; active: number; delayed: number; failed: number } | null;
  latency_ms: { ingest_p95: number | null; end_to_end_p95: number | null; ingest_samples: number; end_to_end_samples: number };
  valkey_memory?: { used_bytes: number; max_bytes: number | null; used_ratio: number | null } | null;
}

export type InspectResult<T> = { ok: true; data: T } | { ok: false; detail: string };

/** `stop` cancels a request early: a batch past its limit doesn't wait out a full request timeout on a lookup. */
export interface InspectClient {
  getJob(jobId: string, stop?: AbortSignal): Promise<InspectResult<JobStatus>>;
  getReading(uuid: string, stop?: AbortSignal): Promise<InspectResult<Reading>>;
  listReadings(limit: number): Promise<InspectResult<{ readings: Reading[] }>>;
  listShipmentReadings(
    shipmentId: string,
    limit: number,
    stop?: AbortSignal,
  ): Promise<InspectResult<{ readings: Reading[] }>>;
  listQuarantine(limit: number): Promise<InspectResult<{ quarantined: Quarantined[] }>>;
  getQuarantined(uuid: string): Promise<InspectResult<Quarantined>>;
  getPipeline(): Promise<InspectResult<PipelineHealth>>;
  /** 202 is `accepted` with the replay's job ID; 400 (still invalid), 404 and 409 (a conflict) are `rejected`. */
  replayQuarantined(uuid: string): Promise<SendResult>;
}

export const JOB_ID_PATTERN = /^tive-[0-9a-f]{64}$/;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Polls start quick and back off, so a job that sits in the queue doesn't cost a status request every 300 ms.
const POLL_FIRST_MS = 300;
const POLL_MAX_MS = 1500;
const POLL_LIMIT_MS = 3000;
export const STOPPED_DETAIL = 'stopped at the batch limit';

// A stop signal aborted with a string reason says why (the follow window ended); the batch limit's timeout doesn't.
const stopDetail = (stop: AbortSignal) => (typeof stop.reason === 'string' ? stop.reason : STOPPED_DETAIL);

/** Calls the API's read-only inspection endpoints with the sender's key; never throws. */
export function createInspectClient(config: Config): InspectClient {
  async function get<T>(path: string, stop?: AbortSignal): Promise<InspectResult<T>> {
    if (stop?.aborted) return { ok: false, detail: stopDetail(stop) };
    try {
      const timeout = AbortSignal.timeout(config.REQUEST_TIMEOUT_MS);
      const response = await fetch(apiUrl(config.API_URL, path), {
        headers: { 'x-api-key': config.API_KEY },
        // fetch would replay x-api-key to whatever origin a redirect names.
        redirect: 'error',
        signal: stop ? AbortSignal.any([timeout, stop]) : timeout,
      });
      if (response.status === 200) return { ok: true, data: (await response.json()) as T };
      if (response.status === 429) return { ok: false, detail: `rate_limited, ${await retryAfter(response)}` };
      return { ok: false, detail: `${response.status} ${await readError(response)}` };
    } catch (err) {
      return { ok: false, detail: stop?.aborted ? stopDetail(stop) : failureDetail(err, config.REQUEST_TIMEOUT_MS) };
    }
  }

  // The IDs come from API answers or the page, so they are checked before they become part of a URL path.
  return {
    getJob: async (jobId, stop) =>
      JOB_ID_PATTERN.test(jobId) ? get(`api/jobs/${jobId}`, stop) : { ok: false, detail: 'invalid job id' },
    getReading: async (uuid, stop) =>
      UUID_PATTERN.test(uuid) ? get(`api/readings/${uuid}`, stop) : { ok: false, detail: 'invalid reading uuid' },
    listReadings: (limit) => get(`api/readings?limit=${limit}`),
    listShipmentReadings: (shipmentId, limit, stop) =>
      get(`api/shipments/${encodeURIComponent(shipmentId)}/readings?limit=${limit}`, stop),
    listQuarantine: (limit) => get(`api/quarantine?limit=${limit}`),
    getQuarantined: async (uuid) =>
      UUID_PATTERN.test(uuid) ? get(`api/quarantine/${uuid}`) : { ok: false, detail: 'invalid quarantine uuid' },
    getPipeline: () => get('api/pipeline'),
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
  /** Aborts at the batch limit: the poll in flight is canceled and no more are made. */
  stop?: AbortSignal;
}

/** Polls the job until it finishes, a request fails, or the deadline passes; returns the last answer. */
export async function waitForJob(
  jobId: string,
  { getJob, sleep, now, deadline, stop }: WaitDeps,
): Promise<InspectResult<JobStatus>> {
  const started = now();
  const until = deadline ?? (() => started + POLL_LIMIT_MS);
  let interval = POLL_FIRST_MS;
  let last: InspectResult<JobStatus> | undefined;
  for (;;) {
    const result = await getJob(jobId, stop);
    // A poll canceled by the stop signal says nothing new: the job is still where the last answer left it.
    if (!result.ok && stop?.aborted && last) return last;
    if (!result.ok || result.data.state === 'completed' || result.data.state === 'failed') return result;
    last = result;
    if (now() >= until() || stop?.aborted) return result;
    await sleep(Math.min(interval, Math.max(0, until() - now())));
    interval = Math.min(Math.round(interval * 1.5), POLL_MAX_MS);
  }
}
