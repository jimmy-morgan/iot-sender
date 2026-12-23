import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { sendPayload } from '../src/send.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const sample = { name: 'Sample', payload: { DeviceId: '863257063350583' } };
let server: Server | undefined;
const requests: { url?: string; headers: IncomingMessage['headers']; body: string }[] = [];

async function serve(handler: Handler): Promise<string> {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      requests.push({ url: req.url, headers: req.headers, body });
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

const config = (API_URL: string, REQUEST_TIMEOUT_MS = 2000): Config => ({ API_URL, TIVE_API_KEY: 'secret', REQUEST_TIMEOUT_MS });

afterEach(async () => {
  requests.length = 0;
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
  server = undefined;
});

describe('sendPayload', () => {
  it('reports 202 as accepted with the job id and sends the key and JSON body', async () => {
    const url = await serve(json(202, { status: 'accepted', job_id: 'tive-abc' }));
    const result = await sendPayload(sample, config(url));
    expect(result).toMatchObject({ name: 'Sample', outcome: 'accepted', status: 202, jobId: 'tive-abc' });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(requests[0]).toMatchObject({
      url: '/api/webhook/tive',
      headers: { 'x-api-key': 'secret', 'content-type': 'application/json' },
      body: JSON.stringify(sample.payload),
    });
  });

  it.each([
    [401, 'unauthorized'],
    [400, 'validation_failed'],
    [503, 'service_unavailable'],
  ])('reports %i as rejected with the error as detail', async (status, error) => {
    const url = await serve(json(status, { error }));
    expect(await sendPayload(sample, config(url))).toMatchObject({ outcome: 'rejected', status, detail: error });
  });

  it('reports 429 as rate_limited with the Retry-After value', async () => {
    const url = await serve(json(429, { error: 'rate_limited', retry_after_seconds: 30 }, { 'retry-after': '30' }));
    expect(await sendPayload(sample, config(url))).toMatchObject({
      outcome: 'rate_limited',
      status: 429,
      detail: 'Retry-After: 30',
    });
  });

  it('reports a server that never answers as failed with the timeout', async () => {
    const url = await serve(() => {});
    expect(await sendPayload(sample, config(url, 100))).toMatchObject({
      outcome: 'failed',
      detail: 'timeout after 100 ms',
    });
  });

  it('reports a refused connection as failed', async () => {
    const url = await serve(json(202, {}));
    server!.close();
    server = undefined;
    const result = await sendPayload(sample, config(url));
    expect(result.outcome).toBe('failed');
    expect(result.status).toBeUndefined();
    expect(result.detail).toContain('ECONNREFUSED');
  });

  it.each(['', '/'])('posts to /api/webhook/tive when API_URL ends with %j', async (suffix) => {
    const url = await serve(json(202, { job_id: 'tive-1' }));
    await sendPayload(sample, config(`${url}${suffix}`));
    expect(requests[0]!.url).toBe('/api/webhook/tive');
  });
});
