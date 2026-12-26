import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { InspectResult, JobStatus } from '../src/inspect.js';
import { EXPECTATIONS, judgeSample, loadSamples, parseSamples, sampleBody } from '../src/samples.js';
import type { SendResult } from '../src/send.js';

const JOB_ID = `tive-${'d'.repeat(64)}`;
const accepted: SendResult = { outcome: 'accepted', status: 202, jobId: JOB_ID, durationMs: 9 };
const job = (state: JobStatus['state'], outcome: JobStatus['outcome']): InspectResult<JobStatus> => ({
  ok: true,
  data: { job_id: JOB_ID, state, outcome },
});
const rejected = (status: number): SendResult => ({ outcome: 'rejected', status, detail: 'validation_failed', durationMs: 2 });

describe('samples', () => {
  it('loads the 13 provided samples, each with an expectation', () => {
    const samples = loadSamples();
    expect(samples).toHaveLength(13);
    expect(samples.map((sample) => sample.name)).toEqual(Object.keys(EXPECTATIONS));
    expect(samples.filter((sample) => EXPECTATIONS[sample.name]!.result === 'stored')).toHaveLength(7);
  });

  it('sends each payload as compact JSON of the file, so a re-run is byte-identical', () => {
    const raw = JSON.parse(readFileSync(new URL('../samples/sample-tive-payloads.json', import.meta.url), 'utf8'));
    loadSamples().forEach((sample, index) => {
      expect(sampleBody(sample)).toBe(JSON.stringify(raw.payloads[index].payload));
      expect(sampleBody(sample)).toBe(sampleBody(sample));
    });
  });

  it('refuses a file without a payloads array or with a nameless sample', () => {
    expect(() => parseSamples('{"payloads": {}}')).toThrow('payloads');
    expect(() => parseSamples('{"payloads": [{"payload": {}}]}')).toThrow('name');
  });
});

describe('judgeSample', () => {
  const stored = EXPECTATIONS['Standard Temperature Shipment'];
  const rejects = EXPECTATIONS['Device A571992 Reading'];

  it.each<[string, SendResult, InspectResult<JobStatus> | undefined, string, boolean]>([
    ['stored', accepted, job('completed', 'stored'), 'stored', true],
    ['already stored on a re-run', accepted, job('completed', 'duplicate'), 'already stored', true],
    ['conflict', accepted, job('completed', 'conflict'), 'conflict', false],
    ['still queued', accepted, job('active', null), 'queued', false],
    ['failed job', accepted, job('failed', 'failed'), 'job failed', false],
    ['rejected', rejected(400), undefined, 'rejected 400', false],
    ['rate limited', { outcome: 'rate_limited', status: 429, durationMs: 1 }, undefined, 'rate limited', false],
  ])('expected stored, %s', (_name, send, result, actual, pass) => {
    expect(judgeSample(stored, { send, job: result })).toEqual({ actual, pass, result: pass ? 'pass' : 'fail' });
  });

  it.each<[string, SendResult, InspectResult<JobStatus> | undefined, boolean]>([
    ['rejected 400 and quarantined', { ...rejected(400), quarantined: true }, undefined, true],
    ['rejected 400 without saying whether it quarantined', rejected(400), undefined, false],
    ['rejected 401', rejected(401), undefined, false],
    ['stored', accepted, job('completed', 'stored'), false],
    ['network failure', { outcome: 'failed', detail: 'timeout', durationMs: 1 }, undefined, false],
  ])('expected rejected 400, %s', (_name, send, result, pass) => {
    expect(judgeSample(rejects, { send, job: result }).pass).toBe(pass);
  });

  it('fails a sample without an expectation', () => {
    expect(judgeSample(undefined, { send: accepted, job: job('completed', 'stored') })).toEqual({
      actual: 'stored',
      result: 'fail',
      pass: false,
    });
  });
});
