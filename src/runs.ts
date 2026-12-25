import { waitForJob, type InspectClient, type InspectResult, type JobStatus } from './inspect.js';
import type { SendResult } from './send.js';

export interface RunDeps {
  send: (body: string) => Promise<SendResult>;
  getJob: InspectClient['getJob'];
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export interface RunItem {
  body: string;
  send: SendResult;
  job?: InspectResult<JobStatus>;
}

/** What happened to one payload, from the webhook answer and, after a 202, the job. */
export type ItemOutcome =
  | 'stored'
  | 'duplicate'
  | 'conflict'
  | 'job_failed'
  | 'queued'
  | 'unavailable'
  | 'rejected'
  | 'rate_limited'
  | 'failed';

export const BURST_DEFAULT = 50;
export const BURST_MAX = 200;
export const BURST_CONCURRENCY = 10;

/** How long jobs are followed after the last send. */
export const RUN_POLL_MS = 3000;

/**
 * Sends each body in order and follows every accepted job at the same time as the remaining sends; all polling
 * stops at one deadline a few seconds after the last send, so a run never waits 3 s per payload.
 */
export async function sendAndFollow(bodies: readonly string[], deps: RunDeps): Promise<RunItem[]> {
  const items: RunItem[] = [];
  const polls: Promise<void>[] = [];
  let deadline = Number.POSITIVE_INFINITY;
  const follow = async (item: RunItem, jobId: string) => {
    item.job = await waitForJob(jobId, { ...deps, deadline: () => deadline });
  };
  for (const body of bodies) {
    const send = await deps.send(body);
    const item: RunItem = { body, send };
    items.push(item);
    if (send.outcome === 'accepted' && send.jobId) polls.push(follow(item, send.jobId));
  }
  deadline = deps.now() + RUN_POLL_MS;
  await Promise.all(polls);
  return items;
}

export function itemOutcome({ send, job }: Pick<RunItem, 'send' | 'job'>): ItemOutcome {
  if (send.outcome !== 'accepted') return send.outcome;
  if (!job?.ok) return 'unavailable';
  const { state, outcome } = job.data;
  if (state === 'failed') return 'job_failed';
  if (state !== 'completed') return 'queued';
  if (outcome === 'stored' || outcome === 'duplicate' || outcome === 'conflict') return outcome;
  return outcome === 'failed' ? 'job_failed' : 'unavailable';
}

export type RunCounts = Record<ItemOutcome, number>;

export function countOutcomes(items: readonly Pick<RunItem, 'send' | 'job'>[]): RunCounts {
  const counts: RunCounts = {
    stored: 0,
    duplicate: 0,
    conflict: 0,
    job_failed: 0,
    queued: 0,
    unavailable: 0,
    rejected: 0,
    rate_limited: 0,
    failed: 0,
  };
  for (const item of items) counts[itemOutcome(item)] += 1;
  return counts;
}

export interface BurstSummary {
  total: number;
  accepted: number;
  rateLimited: number;
  other: number;
  minMs: number;
  medianMs: number;
  maxMs: number;
  elapsedMs: number;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

export function summarizeBurst(results: readonly SendResult[], elapsedMs: number): BurstSummary {
  const durations = results.map((result) => result.durationMs);
  return {
    total: results.length,
    accepted: results.filter((result) => result.status === 202).length,
    rateLimited: results.filter((result) => result.status === 429).length,
    other: results.filter((result) => result.status !== 202 && result.status !== 429).length,
    minMs: durations.length ? Math.min(...durations) : 0,
    medianMs: median(durations),
    maxMs: durations.length ? Math.max(...durations) : 0,
    elapsedMs,
  };
}

/** Sends every body with at most `concurrency` requests in flight; results keep the order of the bodies. */
export async function sendConcurrently(
  bodies: readonly string[],
  send: RunDeps['send'],
  concurrency: number,
): Promise<SendResult[]> {
  const results: SendResult[] = new Array(bodies.length);
  let next = 0;
  const worker = async () => {
    while (next < bodies.length) {
      const index = next++;
      results[index] = await send(bodies[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, bodies.length) }, worker));
  return results;
}
