import { describe, expect, it, vi } from 'vitest';
import type { InspectResult, JobStatus } from '../src/inspect.js';
import {
  countOutcomes,
  itemOutcome,
  median,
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
    expect(deps.getJob).toHaveBeenCalledWith(jobId(1));
    expect(deps.getJob).toHaveBeenCalledWith(jobId(2));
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
      total: 5,
      accepted: 2,
      rateLimited: 1,
      other: 2,
      minMs: 4,
      medianMs: 20,
      maxMs: 5001,
      elapsedMs: 5100,
    });
    expect(summarizeBurst([], 0)).toMatchObject({ total: 0, minMs: 0, medianMs: 0, maxMs: 0 });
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
