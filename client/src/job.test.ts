import { describe, expect, it, vi } from 'vitest';
import type { JobStatus } from '../../src/api-types';
import { followJob, POLL_INTERVAL_MS, POLL_LIMIT_MS, type FollowDeps, type JobPhase } from './job';

const JOB_ID = `tive-${'c'.repeat(64)}`;
const status = (state: JobStatus['state'], outcome: JobStatus['outcome'] = null): JobStatus => ({
  job_id: JOB_ID,
  state,
  outcome,
});

function deps(answers: (JobStatus | Error)[], signal = new AbortController().signal) {
  let clock = 0;
  const updates: JobPhase[] = [];
  const getJob = vi.fn(async () => {
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const sleep = vi.fn(async (ms: number) => {
    clock += ms;
  });
  const followDeps: FollowDeps = { getJob, sleep, now: () => clock, signal, onUpdate: (phase) => updates.push(phase) };
  return { followDeps, getJob, sleep, updates };
}

describe('followJob', () => {
  it('reports each state on the way and stops at completion', async () => {
    const { followDeps, getJob, sleep, updates } = deps([status('waiting'), status('active'), status('completed', 'stored')]);
    const phase = await followJob(JOB_ID, followDeps);
    expect(phase).toEqual({ kind: 'done', status: status('completed', 'stored') });
    expect(updates.map((update) => update.kind === 'polling' && update.status?.state)).toEqual(['waiting', 'active']);
    expect(getJob).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledWith(POLL_INTERVAL_MS, followDeps.signal);
  });

  it('stops at a failed job', async () => {
    const { followDeps } = deps([status('failed')]);
    expect(await followJob(JOB_ID, followDeps)).toEqual({ kind: 'done', status: status('failed') });
  });

  it('gives up with the last state after the limit', async () => {
    const { followDeps, getJob } = deps([status('waiting')]);
    const phase = await followJob(JOB_ID, followDeps);
    expect(phase).toEqual({ kind: 'timeout', status: status('waiting') });
    expect(getJob).toHaveBeenCalledTimes(Math.ceil(POLL_LIMIT_MS / POLL_INTERVAL_MS) + 1);
  });

  it('reports a failed lookup as unavailable', async () => {
    const { followDeps } = deps([new Error('502 Bad Gateway')]);
    expect(await followJob(JOB_ID, followDeps)).toEqual({ kind: 'unavailable', detail: '502 Bad Gateway' });
  });

  it('rejects once aborted instead of reporting anything', async () => {
    const controller = new AbortController();
    const { followDeps, updates } = deps([status('waiting')], controller.signal);
    followDeps.sleep = async () => controller.abort(new DOMException('aborted', 'AbortError'));
    await expect(followJob(JOB_ID, { ...followDeps, signal: controller.signal })).rejects.toThrow('aborted');
    expect(updates).toHaveLength(1);
  });
});
