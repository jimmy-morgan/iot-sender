import { waitForJob, type InspectClient, type InspectResult, type JobStatus } from './inspect.js';
import type { SendResult } from './send.js';

export interface RunDeps {
  /** `stop` aborts when the batch reaches its limit, so a request in flight then doesn't run past it. */
  send: (body: string, stop?: AbortSignal) => Promise<SendResult>;
  getJob: (jobId: string, stop?: AbortSignal) => ReturnType<InspectClient['getJob']>;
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
export const FOLLOW_WINDOW_DETAIL = `no answer within the ${RUN_POLL_MS / 1000} s follow window`;

// The request timeout is long enough for a sleeping API to wake, so it can't also bound a batch: an API that
// stays unreachable would otherwise cost one full timeout per payload. A batch stops sending at whichever comes
// first, and the rest are reported as not sent.
export const BATCH_LIMIT_MS = 120_000;
export const MAX_CONSECUTIVE_FAILURES = 2;
// At most this many job-status requests at once, so following a 50-reading trip stays a trickle of reads.
export const POLL_CONCURRENCY = 4;

// A timeout, a network error or a 5xx all mean the API can't take the batch right now.
const isOutage = (result: SendResult) => result.outcome === 'failed' || (result.status !== undefined && result.status >= 500);

export function notSent(reason: string): SendResult {
  return { outcome: 'failed', detail: `not sent: ${reason}`, durationMs: 0 };
}

export type BatchGuard = ReturnType<typeof batchGuard>;

/** Calls `fn` with at most `limit` calls running at once. */
export function limitConcurrency<A extends unknown[], R>(fn: (...args: A) => Promise<R>, limit: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (...args: A): Promise<R> => {
    if (running >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    running += 1;
    try {
      return await fn(...args);
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}

/** Decides before each send whether a batch should go on; `record` is told every result. */
export function batchGuard(now: () => number, limitMs = BATCH_LIMIT_MS) {
  const started = now();
  let failuresInARow = 0;
  const deadline = AbortSignal.timeout(limitMs);
  return {
    /** Aborts at the limit, for the requests still in flight. */
    signal: deadline,
    stopReason(): string | null {
      if (failuresInARow >= MAX_CONSECUTIVE_FAILURES) {
        return `stopped after ${MAX_CONSECUTIVE_FAILURES} failures in a row (timeouts, network errors or 5xx)`;
      }
      if (deadline.aborted || now() - started >= limitMs) return `stopped at the ${limitMs / 1000} s batch limit`;
      return null;
    },
    record(result: SendResult) {
      failuresInARow = isOutage(result) ? failuresInARow + 1 : 0;
    },
  };
}

/**
 * Sends each body in order and follows every accepted job at the same time as the remaining sends; all polling
 * stops at one deadline a few seconds after the last send, so a run never waits 3 s per payload. The batch limit
 * covers the polls as well as the sends; pass `guard` to have it cover lookups made after this returns too.
 */
export async function sendAndFollow(
  bodies: readonly string[],
  deps: RunDeps,
  guard: BatchGuard = batchGuard(deps.now),
): Promise<RunItem[]> {
  const items: RunItem[] = [];
  const polls: Promise<void>[] = [];
  let deadline = Number.POSITIVE_INFINITY;
  const getJob = limitConcurrency(deps.getJob, POLL_CONCURRENCY);
  // Ends the follow window: polls still waiting on an answer when it closes are canceled, not left to time out.
  const window = new AbortController();
  const stop = AbortSignal.any([guard.signal, window.signal]);
  const follow = async (item: RunItem, jobId: string) => {
    item.job = await waitForJob(jobId, { ...deps, getJob, deadline: () => deadline, stop });
  };
  for (const body of bodies) {
    const stop = guard.stopReason();
    const send = stop ? notSent(stop) : await deps.send(body, guard.signal);
    if (!stop) guard.record(send);
    const item: RunItem = { body, send };
    items.push(item);
    if (send.outcome === 'accepted' && send.jobId) polls.push(follow(item, send.jobId));
  }
  deadline = deps.now() + RUN_POLL_MS;
  const closeWindow = setTimeout(() => window.abort(FOLLOW_WINDOW_DETAIL), RUN_POLL_MS);
  try {
    await Promise.all(polls);
  } finally {
    clearTimeout(closeWindow);
  }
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
  requested: number;
  /** Requests actually made; the rest were skipped once the batch stopped. */
  attempted: number;
  skipped: number;
  accepted: number;
  rateLimited: number;
  /** Attempted requests that got neither 202 nor 429 (other statuses, timeouts, network errors). */
  other: number;
  /** Latency over attempted requests only. */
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

export const wasSkipped = (result: SendResult) => result.detail?.startsWith('not sent: ') === true;

export function summarizeBurst(results: readonly SendResult[], elapsedMs: number): BurstSummary {
  const attempted = results.filter((result) => !wasSkipped(result));
  const durations = attempted.map((result) => result.durationMs);
  return {
    requested: results.length,
    attempted: attempted.length,
    skipped: results.length - attempted.length,
    accepted: attempted.filter((result) => result.status === 202).length,
    rateLimited: attempted.filter((result) => result.status === 429).length,
    other: attempted.filter((result) => result.status !== 202 && result.status !== 429).length,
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
  now: () => number = Date.now,
): Promise<SendResult[]> {
  const results: SendResult[] = new Array(bodies.length);
  const guard = batchGuard(now);
  let next = 0;
  const worker = async () => {
    while (next < bodies.length) {
      const index = next++;
      const stop = guard.stopReason();
      if (stop) {
        results[index] = notSent(stop);
        continue;
      }
      results[index] = await send(bodies[index]!, guard.signal);
      guard.record(results[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, bodies.length) }, worker));
  return results;
}
