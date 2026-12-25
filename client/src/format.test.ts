import { describe, expect, it } from 'vitest';
import type { JobStatus, SendResult } from '../../src/api-types';
import { badge, CONFLICT_LINE, itemDetail, pipeline, prettyJson, resultLines, temperatureTone, utcIso } from './format';
import type { Tracked } from './job';

const JOB_ID = `tive-${'d'.repeat(64)}`;
const ACCEPTED: SendResult = { outcome: 'accepted', status: 202, jobId: JOB_ID, durationMs: 40 };
const done = (fields: Partial<JobStatus>): Tracked => ({
  result: ACCEPTED,
  phase: { kind: 'done', status: { job_id: JOB_ID, state: 'completed', outcome: null, ...fields } },
});

describe('badge and result lines', () => {
  it('moves from accepted through the job state to stored', () => {
    expect(badge({ result: ACCEPTED, phase: { kind: 'polling' } })).toEqual({ label: 'accepted', tone: 'blue' });
    const waiting: Tracked = { result: ACCEPTED, phase: { kind: 'polling', status: { job_id: JOB_ID, state: 'waiting', outcome: null } } };
    expect(badge(waiting).label).toBe('waiting');
    const stored = done({ outcome: 'stored', reading_uuid: 'r-1', device_uuid: 'd-1' });
    expect(badge(stored)).toEqual({ label: 'stored', tone: 'green' });
    expect(resultLines(stored)).toEqual(['accepted · 202 · 40 ms', `Job ID: ${JOB_ID}`, 'stored · reading r-1 · device d-1']);
  });

  it('marks a repeat of a completed job, a duplicate and a conflict', () => {
    expect(badge({ ...done({ outcome: 'stored' }), repeat: true }).label).toBe('same job');
    expect(resultLines({ ...done({ outcome: 'stored' }), repeat: true }).at(-1)).toBe(
      'Duplicate: same job as the previous send, nothing new stored',
    );
    expect(resultLines(done({ outcome: 'duplicate', reading_uuid: 'r-1' })).at(-1)).toBe(
      'duplicate · this reading was already stored, nothing new stored · stored reading r-1',
    );
    expect(badge(done({ outcome: 'conflict' })).tone).toBe('amber');
    expect(resultLines(done({ outcome: 'conflict', reading_uuid: 'r-1' })).at(-1)).toBe(`${CONFLICT_LINE} · stored reading r-1`);
  });

  it('shows webhook refusals and lookups that did not finish', () => {
    const rejected: Tracked = { result: { outcome: 'rejected', status: 400, detail: 'validation_failed', durationMs: 3 } };
    expect(badge(rejected)).toEqual({ label: 'rejected 400', tone: 'red' });
    expect(resultLines(rejected)).toEqual(['rejected · 400 · 3 ms', 'validation_failed']);
    expect(badge({ result: ACCEPTED, phase: { kind: 'timeout' } }).label).toBe('still queued');
    expect(resultLines({ result: ACCEPTED, phase: { kind: 'unavailable', detail: '502 x' } }).at(-1)).toBe('Result unavailable: 502 x');
  });
});

describe('helpers', () => {
  it('formats times, JSON and run details', () => {
    expect(utcIso(1_766_491_200_000)).toBe('2025-12-23T12:00:00Z');
    expect(utcIso('x')).toBe('–');
    expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyJson('not json')).toBe('not json');
    expect(itemDetail({ send: ACCEPTED, outcome: 'queued', job: { ok: true, data: { job_id: JOB_ID, state: 'waiting', outcome: null } } })).toBe(
      `waiting after 3 s: GET /api/jobs/${JOB_ID}`,
    );
  });

  it('colors temperatures by the 2–8 °C cold-chain range', () => {
    expect([null, 1.9, 2, 8, 8.1].map(temperatureTone)).toEqual([null, 'blue', 'green', 'green', 'red']);
  });
});

describe('pipeline', () => {
  it('stops at Sent when the webhook refuses', () => {
    const rejected: Tracked = { result: { outcome: 'rejected', status: 400, durationMs: 3 } };
    expect(pipeline(rejected)).toMatchObject({ reached: 0, tone: 'red', active: false, labels: ['Rejected 400', 'Queued', 'Processing', 'Stored'] });
  });

  it('follows the queue and the worker, then names the outcome', () => {
    const at = (state: JobStatus['state']): Tracked => ({
      result: ACCEPTED,
      phase: { kind: 'polling', status: { job_id: JOB_ID, state, outcome: null } },
    });
    expect(pipeline({ result: ACCEPTED, phase: { kind: 'polling' } })).toMatchObject({ reached: 1, active: true });
    expect(pipeline(at('waiting'))).toMatchObject({ reached: 1, active: true });
    expect(pipeline(at('active'))).toMatchObject({ reached: 2, active: true });
    expect(pipeline(done({ outcome: 'stored' }))).toMatchObject({ reached: 3, tone: 'green', active: false });
    expect(pipeline(done({ outcome: 'conflict' })).labels[3]).toBe('Conflict');
    expect(pipeline({ result: ACCEPTED, phase: { kind: 'timeout' } })).toMatchObject({ reached: 1, tone: 'amber', active: false });
  });
});
