import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config.js';
import { createInspectClient, waitForJob, type InspectResult, type JobStatus } from '../src/inspect.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const JOB_ID = `tive-${'a'.repeat(64)}`;
const UUID = '019b4f2e-0000-7000-8000-000000000001';
let server: Server | undefined;
const requests: { url?: string; headers: IncomingMessage['headers'] }[] = [];

async function serve(handler: Handler): Promise<string> {
  server = createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    handler(req, res);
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
  TIVE_API_KEY: 'secret',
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
    expect(getJob).toHaveBeenCalledTimes(11);
  });

  it('stops at the first failed request', async () => {
    const getJob = vi.fn(async (): Promise<InspectResult<JobStatus>> => ({ ok: false, detail: '401 unauthorized' }));
    const { now, sleep } = clock();
    expect(await waitForJob(JOB_ID, { getJob, now, sleep })).toEqual({ ok: false, detail: '401 unauthorized' });
    expect(getJob).toHaveBeenCalledOnce();
  });
});
