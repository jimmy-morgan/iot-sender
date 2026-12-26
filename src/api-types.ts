// The JSON the server's /api routes answer with, shared with the React client through type-only imports.
import type { InspectResult, JobStatus, PipelineHealth, Quarantined, Reading } from './inspect.js';
import type { FormInput } from './mock-tive.js';
import type { BurstSummary, ItemOutcome, RunCounts } from './runs.js';
import type { SampleVerdict } from './samples.js';
import type { SendResult } from './send.js';
import type { TripInput } from './trip.js';

export type { FormInput, ItemOutcome, JobStatus, PipelineHealth, Quarantined, Reading, SendResult, TripInput };

export interface PresetInfo {
  name: string;
  label: string;
  expects: string;
  note: string | null;
  values: FormInput;
}

export type { ApiStatus } from './api-status.js';

export interface AppConfig {
  target: string;
  docsUrl: string;
  queueDashboardUrl: string | null;
  readmeLinks: { label: string; href: string }[];
  formDefaults: FormInput;
  presets: PresetInfo[];
  tripDefaults: TripInput;
  samples: { count: number } | { error: string };
  limits: {
    burstDefault: number;
    burstMax: number;
    burstConcurrency: number;
    maxTripReadings: number;
    maxIntervalMinutes: number;
    excursionThresholdC: number;
  };
}

/** `body` is the exact JSON text sent, so Resend can post it again byte for byte. */
export interface SendResponse {
  result: SendResult;
  body: string;
}

export interface FollowedItem {
  send: SendResult;
  job?: InspectResult<JobStatus>;
  outcome: ItemOutcome;
}

export interface SampleRow extends FollowedItem {
  name: string;
  description: string;
  expected: string | null;
  verdict: SampleVerdict;
}

export interface TripItem extends FollowedItem {
  timestampMs: number;
  celsius: number;
  latitude: number;
  longitude: number;
  method: string;
}

export interface TripResponse {
  seed: number;
  shipmentId: string;
  items: TripItem[];
  counts: RunCounts;
  shipment: { count: number } | { error: string } | null;
}

export interface BurstResponse {
  summary: BurstSummary;
  otherDetail: string | null;
  skippedDetail: string | null;
  /** The last accepted job by send order; the page follows it to reload once the queue has drained. */
  lastJobId: string | null;
}
