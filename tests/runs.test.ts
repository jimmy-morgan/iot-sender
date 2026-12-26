import { describe, expect, it, vi } from 'vitest';
import type { InspectResult, JobStatus } from '../src/inspect.js';
import {
  BATCH_LIMIT_MS,
  batchGuard,
  countOutcomes,
  itemOutcome,
  limitConcurrency,
  median,
  notSent,
  sendAndFollow,
  sendConcurrently,
  summarizeBurst,
  type RunDeps,
} from '../src/runs.js';
import type { SendResult } from '../src/send.js';

const jobId = (index: number) => `tive-${String(index).repeat(64).slice(0, 64)}`;
const accepted = (index: number): SendResult => ({ outcome: 'accepted', status: 202, jobId: jobId(index), durationMs: 5 });
const status = (state: JobStatus['state'], outcome: JobStatus['outcome'] = null): InspectResult<JobStatus> => ({
  ok: true,
  data: { job_id: jobId(1), state, outcome },
});

function clock() {
  let time = 0;
  return { now: () => time, sleep: vi.fn(async (ms: number) => void (time += ms)) };
}

describe('sendAndFollow', () => {
  it('sends in order and follows only accepted jobs', async () => {
    const sent: string[] = [];
    const results: SendResult[] = [
      accepted(1),
      { outcome: 'rejected', status: 400, detail: 'validation_failed', durationMs: 3 },
      accepted(2),
    ];
    const deps: RunDeps = {
      send: vi.fn(async (body) => {
        sent.push(body);
        return results[sent.length - 1]!;
      }),
      getJob: vi.fn(async () => status('completed', 'stored')),
      ...clock(),
    };
    const items = await sendAndFollow(['a', 'b', 'c'], deps);
    expect(sent).toEqual(['a', 'b', 'c']);
    expect(deps.getJob).toHaveBeenCalledTimes(2);
    expect(deps.getJob).toHaveBeenCalledWith(jobId(1), expect.any(AbortSignal));
    expect(deps.getJob).toHaveBeenCalledWith(jobId(2), expect.any(AbortSignal));
    expect(items.map(itemOutcome)).toEqual(['stored', 'rejected', 'stored']);
    expect(items[1]!.job).toBeUndefined();
  });

  it('stops every poll at one shared deadline 3 s after the last send', async () => {
    const { now, sleep } = clock();
    const getJob = vi.fn(async () => status('waiting'));
    const items = await sendAndFollow(['a', 'b', 'c', 'd'], {
      send: async () => accepted(1),
      getJob,
      now,
      sleep,
    });
    expect(items.map(itemOutcome)).toEqual(['queued', 'queued', 'queued', 'queued']);
    // Four pollers share the fake clock, so 3 s pass after roughly 10 sleeps in total, not 10 each.
    expect(now()).toBeLessThanOrEqual(3000 + 4 * 300);
    expect(getJob.mock.calls.length).toBeLessThan(4 * 11);
  });
});

describe('itemOutcome', () => {
  it.each<[string, SendResult, InspectResult<JobStatus> | undefined, string]>([
    ['stored', accepted(1), status('completed', 'stored'), 'stored'],
    ['duplicate', accepted(1), status('completed', 'duplicate'), 'duplicate'],
    ['conflict', accepted(1), status('completed', 'conflict'), 'conflict'],
    ['failed job', accepted(1), status('failed', 'failed'), 'job_failed'],
    ['queued', accepted(1), status('active'), 'queued'],
    ['lookup failure', accepted(1), { ok: false, detail: '401 unauthorized' }, 'unavailable'],
    ['no job', accepted(1), undefined, 'unavailable'],
    ['rejected', { outcome: 'rejected', status: 400, durationMs: 1 }, undefined, 'rejected'],
    ['rate limited', { outcome: 'rate_limited', status: 429, durationMs: 1 }, undefined, 'rate_limited'],
    ['network failure', { outcome: 'failed', detail: 'timeout', durationMs: 1 }, undefined, 'failed'],
  ])('classifies %s', (_name, send, job, expected) => {
    expect(itemOutcome({ send, job })).toBe(expected);
  });

  it('counts each outcome', () => {
    const counts = countOutcomes([
      { send: accepted(1), job: status('completed', 'stored') },
      { send: accepted(1), job: status('completed', 'stored') },
      { send: accepted(1), job: status('completed', 'conflict') },
      { send: { outcome: 'rejected', status: 400, durationMs: 1 } },
    ]);
    expect(counts).toMatchObject({ stored: 2, conflict: 1, rejected: 1, duplicate: 0, failed: 0 });
  });
});

describe('burst', () => {
  it.each<[number[], number]>([
    [[], 0],
    [[5], 5],
    [[9, 1, 5], 5],
    [[4, 1, 3, 2], 3],
    [[10, 20], 15],
  ])('median of %j is %i', (values, expected) => {
    expect(median(values)).toBe(expected);
  });

  it('summarizes 202, 429 and other answers with min, median and max latency', () => {
    const results: SendResult[] = [
      { outcome: 'accepted', status: 202, jobId: 'x', durationMs: 40 },
      { outcome: 'accepted', status: 202, jobId: 'y', durationMs: 10 },
      { outcome: 'rate_limited', status: 429, detail: 'Retry-After: 5', durationMs: 4 },
      { outcome: 'rejected', status: 400, detail: 'validation_failed', durationMs: 20 },
      { outcome: 'failed', detail: 'timeout after 5000 ms', durationMs: 5001 },
    ];
    expect(summarizeBurst(results, 5100)).toEqual({
      requested: 5,
      attempted: 5,
      skipped: 0,
      accepted: 2,
      rateLimited: 1,
      other: 2,
      minMs: 4,
      medianMs: 20,
      maxMs: 5001,
      elapsedMs: 5100,
    });
    expect(summarizeBurst([], 0)).toMatchObject({ requested: 0, minMs: 0, medianMs: 0, maxMs: 0 });
  });

  it('sends every body with limited concurrency and keeps the order of results', async () => {
    let inFlight = 0;
    let peak = 0;
    const send = vi.fn(async (body: string): Promise<SendResult> => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, Number(body) % 3));
      inFlight -= 1;
      return { outcome: 'accepted', status: 202, jobId: body, durationMs: 1 };
    });
    const bodies = Array.from({ length: 25 }, (_, index) => String(index));
    const results = await sendConcurrently(bodies, send, 4);
    expect(send).toHaveBeenCalledTimes(25);
    expect(peak).toBe(4);
    expect(results.map((result) => result.jobId)).toEqual(bodies);
  });
});

describe('batch limits', () => {
  const failed: SendResult = { outcome: 'failed', detail: 'timeout after 60000 ms', durationMs: 60_000 };
  const accepted: SendResult = { outcome: 'accepted', status: 202, detail: 'job', durationMs: 5 };

  it('stops a sequential run after two connection failures in a row and reports the rest as not sent', async () => {
    const send = vi.fn(async () => failed);
    const items = await sendAndFollow(['a', 'b', 'c', 'd'], {
      send,
      getJob: vi.fn(),
      sleep: async () => {},
      now: () => 0,
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(items.map((item) => item.send.detail)).toEqual([
      'timeout after 60000 ms',
      'timeout after 60000 ms',
      'not sent: stopped after 2 failures in a row (timeouts, network errors or 5xx)',
      'not sent: stopped after 2 failures in a row (timeouts, network errors or 5xx)',
    ]);
  });

  it('resets the failure count after a success', () => {
    const guard = batchGuard(() => 0);
    guard.record(failed);
    guard.record(accepted);
    guard.record(failed);
    expect(guard.stopReason()).toBeNull();
  });

  it('stops at the batch time limit', () => {
    let clock = 0;
    const guard = batchGuard(() => clock);
    clock = BATCH_LIMIT_MS;
    expect(guard.stopReason()).toBe('stopped at the 120 s batch limit');
  });

  it('stops a concurrent burst the same way', async () => {
    const send = vi.fn(async () => failed);
    const results = await sendConcurrently(['a', 'b', 'c', 'd', 'e'], send, 1, () => 0);
    expect(send).toHaveBeenCalledTimes(2);
    expect(results.slice(2).every((result) => result.detail?.startsWith('not sent'))).toBe(true);
  });
});

describe('batch deadline in flight', () => {
  it('counts 5xx answers as failures', async () => {
    const unavailable: SendResult = { outcome: 'rejected', status: 503, detail: 'service_unavailable', durationMs: 59_000 };
    const send = vi.fn(async () => unavailable);
    const items = await sendAndFollow(['a', 'b', 'c'], { send, getJob: vi.fn(), sleep: async () => {}, now: () => 0 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(items[2]!.send.detail).toMatch(/^not sent: stopped after 2 failures/);
  });

  it('hands every request the batch signal, which aborts at the limit', async () => {
    const guard = batchGuard(() => 0, 30);
    expect(guard.signal.aborted).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(guard.signal.aborted).toBe(true);
    expect(guard.stopReason()).toBe('stopped at the 0.03 s batch limit');
    const send = vi.fn(async (_body: string, _stop?: AbortSignal) => ({ outcome: 'accepted' as const, status: 202, durationMs: 1 }));
    await sendConcurrently(['a'], send, 1, () => 0);
    expect(send.mock.calls[0]![1]).toBeInstanceOf(AbortSignal);
  });
});

describe('burst summary with skipped requests', () => {
  it('counts skipped requests apart and leaves them out of the latency', () => {
    const results: SendResult[] = [
      { outcome: 'failed', detail: 'timeout after 250 ms', durationMs: 250 },
      notSent('stopped after 2 failures in a row (timeouts, network errors or 5xx)'),
      notSent('stopped after 2 failures in a row (timeouts, network errors or 5xx)'),
    ];
    expect(summarizeBurst(results, 300)).toMatchObject({
      requested: 3,
      attempted: 1,
      skipped: 2,
      other: 1,
      minMs: 250,
      medianMs: 250,
      maxMs: 250,
    });
  });
});

describe('limitConcurrency', () => {
  it('keeps at most the limit running at once', async () => {
    let running = 0;
    let peak = 0;
    const work = limitConcurrency(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
    }, 2);
    await Promise.all(Array.from({ length: 7 }, () => work()));
    expect(peak).toBe(2);
  });
});

describe('follow window', () => {
  it('cancels a status request still waiting when the window closes, keeping the last answer', async () => {
    let calls = 0;
    const getJob = vi.fn(async (jobId: string, stop?: AbortSignal) => {
      calls += 1;
      if (calls === 1) return { ok: true as const, data: { job_id: jobId, state: 'waiting' as const, outcome: null } };
      return new Promise<{ ok: false; detail: string }>((resolve) =>
        stop!.addEventListener('abort', () => resolve({ ok: false, detail: String(stop!.reason) })),
      );
    });
    const started = Date.now();
    const [item] = await sendAndFollow(['a'], {
      send: async () => ({ outcome: 'accepted', status: 202, jobId: `tive-${'a'.repeat(64)}`, durationMs: 1 }),
      getJob,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: Date.now,
    });
    expect(Date.now() - started).toBeLessThan(3600);
    expect(item!.job).toMatchObject({ ok: true, data: { state: 'waiting' } });
    expect(itemOutcome(item!)).toBe('queued');
  });
});
