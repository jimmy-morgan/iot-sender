import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { createInspectClient, waitForJob, type InspectResult, type JobStatus } from '../src/inspect.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const JOB_ID = `tive-${'a'.repeat(64)}`;
const UUID = '019b4f2e-0000-7000-8000-000000000001';
let server: Server | undefined;
const requests: { method?: string; url?: string; headers: IncomingMessage['headers']; body: string }[] = [];

async function serve(handler: Handler): Promise<string> {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, res);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Handler {
  return (_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
}

const config = (API_URL: string): Config => ({
  HOST: '127.0.0.1',
  PORT: 3001,
  API_URL,
  API_KEY: 'secret',
  SENDER_PASSWORD: 'password',
  REQUEST_TIMEOUT_MS: 2000,
});

afterEach(async () => {
  requests.length = 0;
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
  server = undefined;
});

describe('inspect client', () => {
  it('fetches a job under the API_URL path prefix with the key', async () => {
    const status = { job_id: JOB_ID, state: 'completed', outcome: 'duplicate' };
    const url = await serve(json(200, status));
    expect(await createInspectClient(config(`${url}/ingest`)).getJob(JOB_ID)).toEqual({ ok: true, data: status });
    expect(requests[0]).toMatchObject({ url: `/ingest/api/jobs/${JOB_ID}`, headers: { 'x-api-key': 'secret' } });
  });

  it('lists readings with the limit and fetches one reading', async () => {
    const url = await serve(json(200, { readings: [] }));
    const client = createInspectClient(config(url));
    await client.listReadings(10);
    await client.getReading(UUID);
    expect(requests.map((request) => request.url)).toEqual(['/api/readings?limit=10', `/api/readings/${UUID}`]);
  });

  it('never fetches a malformed job id or reading uuid', async () => {
    const url = await serve(json(200, {}));
    const client = createInspectClient(config(url));
    expect(await client.getJob('../readings?limit=100')).toEqual({ ok: false, detail: 'invalid job id' });
    expect(await client.getReading('not-a-uuid/../../admin')).toEqual({ ok: false, detail: 'invalid reading uuid' });
    expect(requests).toEqual([]);
  });

  it('reports a 429 as rate_limited with the Retry-After value', async () => {
    const url = await serve(json(429, { error: 'rate_limited' }, { 'retry-after': '30' }));
    expect(await createInspectClient(config(url)).getJob(JOB_ID)).toEqual({
      ok: false,
      detail: 'rate_limited, Retry-After: 30',
    });
  });

  it('reports any other status with its error', async () => {
    const url = await serve(json(503, { error: 'service_unavailable' }));
    expect(await createInspectClient(config(url)).listReadings(10)).toEqual({
      ok: false,
      detail: '503 service_unavailable',
    });
  });

  it('refuses a redirect', async () => {
    const url = await serve((_req, res) => {
      res.writeHead(307, { location: 'http://127.0.0.1:9/collect' });
      res.end();
    });
    const result = await createInspectClient(config(url)).listReadings(10);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.detail).toContain('redirect');
  });
});

describe('shipments and quarantine', () => {
  const QUARANTINED = {
    uuid: UUID,
    stage: 'validation',
    reason: 'validation_failed: /Location/Latitude must be <= 90',
    device_imei: '863257063350583',
    entry_time_epoch: 1739215646000,
    receive_count: 2,
    first_received_at: '2026-12-24T10:00:00.000Z',
    last_received_at: '2026-12-24T11:00:00.000Z',
    replayed_at: null,
    replay_job_id: null,
    body: { DeviceId: '863257063350583' },
  };

  it('lists a shipment\'s readings with the shipment ID URL-encoded', async () => {
    const url = await serve(json(200, { readings: [] }));
    const result = await createInspectClient(config(`${url}/ingest`)).listShipmentReadings(
      'CL-13686/PHARMA-SHIP/COLD LOGISTICS',
      50,
    );
    expect(result).toEqual({ ok: true, data: { readings: [] } });
    expect(requests[0]).toMatchObject({
      method: 'GET',
      url: '/ingest/api/shipments/CL-13686%2FPHARMA-SHIP%2FCOLD%20LOGISTICS/readings?limit=50',
      headers: { 'x-api-key': 'secret' },
    });
  });

  it('lists quarantined payloads and fetches one', async () => {
    const url = await serve((req, res) =>
      json(200, req.url?.startsWith('/api/quarantine?') ? { quarantined: [QUARANTINED] } : QUARANTINED)(req, res),
    );
    const client = createInspectClient(config(url));
    expect(await client.listQuarantine(10)).toEqual({ ok: true, data: { quarantined: [QUARANTINED] } });
    expect(await client.getQuarantined(UUID)).toEqual({ ok: true, data: QUARANTINED });
    expect(requests.map((request) => request.url)).toEqual(['/api/quarantine?limit=10', `/api/quarantine/${UUID}`]);
  });

  it('replays with a bodiless POST and the key, and reports the job ID', async () => {
    const url = await serve(json(202, { status: 'accepted', job_id: JOB_ID }));
    const result = await createInspectClient(config(url)).replayQuarantined(UUID);
    expect(result).toMatchObject({ outcome: 'accepted', status: 202, jobId: JOB_ID });
    expect(requests[0]).toMatchObject({ method: 'POST', url: `/api/quarantine/${UUID}/replay`, body: '' });
    expect(requests[0]!.headers['x-api-key']).toBe('secret');
    expect(requests[0]!.headers['content-type']).toBeUndefined();
  });

  it.each([
    [400, { error: 'validation_failed', message: '/Location/Latitude must be <= 90' }, 'validation_failed: /Location/Latitude must be <= 90'],
    [404, { error: 'not_found' }, 'not_found'],
    [409, { error: 'not_replayable' }, 'not_replayable'],
  ])('reports a %i replay answer as rejected with its error', async (status, body, detail) => {
    const url = await serve(json(status, body));
    expect(await createInspectClient(config(url)).replayQuarantined(UUID)).toMatchObject({
      outcome: 'rejected',
      status,
      detail,
    });
  });

  it('never calls the API for a malformed quarantine uuid', async () => {
    const url = await serve(json(200, {}));
    const client = createInspectClient(config(url));
    expect(await client.getQuarantined('../readings')).toEqual({ ok: false, detail: 'invalid quarantine uuid' });
    expect(await client.replayQuarantined('../../webhook/tive')).toMatchObject({
      outcome: 'rejected',
      detail: 'invalid quarantine uuid',
    });
    expect(requests).toEqual([]);
  });

  it('refuses a redirect on replay', async () => {
    const url = await serve((_req, res) => {
      res.writeHead(307, { location: 'http://127.0.0.1:9/collect' });
      res.end();
    });
    const result = await createInspectClient(config(url)).replayQuarantined(UUID);
    expect(result.outcome).toBe('failed');
    expect(result.detail).toContain('redirect');
  });
});

describe('waitForJob', () => {
  const status = (state: JobStatus['state']): InspectResult<JobStatus> => ({
    ok: true,
    data: { job_id: JOB_ID, state, outcome: null },
  });

  function clock() {
    let time = 0;
    return { now: () => time, sleep: vi.fn(async (ms: number) => void (time += ms)) };
  }

  it('polls every 300 ms until the job finishes', async () => {
    const answers = [status('waiting'), status('active'), status('completed')];
    const getJob = vi.fn(async () => answers.shift()!);
    const { now, sleep } = clock();
    expect(await waitForJob(JOB_ID, { getJob, now, sleep })).toEqual(status('completed'));
    expect(getJob).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledWith(300);
  });

  it('stops after about 3 seconds with the last state', async () => {
    const getJob = vi.fn(async () => status('waiting'));
    const { now, sleep } = clock();
    expect(await waitForJob(JOB_ID, { getJob, now, sleep })).toEqual(status('waiting'));
    expect(now()).toBe(3000);
    // Backing off from 300 ms (300, 450, 675, 1012, then the rest of the 3 s) takes 6 polls rather than 11.
    expect(getJob).toHaveBeenCalledTimes(6);
  });

  it('stops polling when the batch signal aborts', async () => {
    const getJob = vi.fn(async () => status('waiting'));
    const { now, sleep } = clock();
    const stop = new AbortController();
    const sleeping = async (ms: number) => {
      if (getJob.mock.calls.length === 2) stop.abort();
      await sleep(ms);
    };
    await waitForJob(JOB_ID, { getJob, now, sleep: sleeping, stop: stop.signal });
    expect(getJob).toHaveBeenCalledTimes(3);
    expect(getJob.mock.calls[0]).toEqual([JOB_ID, stop.signal]);
  });

  it('stops at a deadline read on every poll', async () => {
    const getJob = vi.fn(async () => status('waiting'));
    const { now } = clock();
    let deadline = Number.POSITIVE_INFINITY;
    const sleep = async () => {
      if (getJob.mock.calls.length === 4) deadline = 0;
    };
    expect(await waitForJob(JOB_ID, { getJob, now, sleep, deadline: () => deadline })).toEqual(status('waiting'));
    expect(getJob).toHaveBeenCalledTimes(5);
  });

  it('stops at the first failed request', async () => {
    const getJob = vi.fn(async (): Promise<InspectResult<JobStatus>> => ({ ok: false, detail: '401 unauthorized' }));
    const { now, sleep } = clock();
    expect(await waitForJob(JOB_ID, { getJob, now, sleep })).toEqual({ ok: false, detail: '401 unauthorized' });
    expect(getJob).toHaveBeenCalledOnce();
  });
});
