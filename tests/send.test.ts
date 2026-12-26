import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { apiUrl, sendPayload } from '../src/send.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const payload = JSON.stringify({ DeviceId: '863257063350583' });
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

const config = (API_URL: string, REQUEST_TIMEOUT_MS = 2000): Config => ({
  HOST: '127.0.0.1',
  PORT: 3001,
  API_URL,
  API_KEY: 'secret',
  SENDER_PASSWORD: 'password',
  REQUEST_TIMEOUT_MS,
});

afterEach(async () => {
  requests.length = 0;
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
  server = undefined;
});

describe('apiUrl', () => {
  it.each([
    ['http://api.test', 'http://api.test/api/jobs/x'],
    ['http://api.test/', 'http://api.test/api/jobs/x'],
    ['http://api.test/ingest', 'http://api.test/ingest/api/jobs/x'],
    ['http://api.test/ingest/', 'http://api.test/ingest/api/jobs/x'],
  ])('keeps the base path of %s', (base, expected) => {
    expect(apiUrl(base, 'api/jobs/x').href).toBe(expected);
  });
});

describe('sendPayload', () => {
  it('reports 202 as accepted with the job id and sends the key and JSON body', async () => {
    const url = await serve(json(202, { status: 'accepted', job_id: 'tive-abc' }));
    const result = await sendPayload(payload, config(url));
    expect(result).toMatchObject({ outcome: 'accepted', status: 202, jobId: 'tive-abc' });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(requests[0]).toMatchObject({
      url: '/api/webhook/tive',
      headers: { 'x-api-key': 'secret', 'content-type': 'application/json' },
      body: payload,
    });
  });

  it('posts the given text byte for byte, even when it is not what the sender would build', async () => {
    const url = await serve(json(400, { error: 'validation_failed' }));
    const body = '{ "DeviceId" : "86325706335058",\t"x": "é" }';
    await sendPayload(body, config(url));
    expect(requests[0]!.body).toBe(body);
  });

  it.each([
    [401, 'unauthorized'],
    [400, 'validation_failed'],
    [503, 'service_unavailable'],
  ])('reports %i as rejected with the error as detail', async (status, error) => {
    const url = await serve(json(status, { error }));
    expect(await sendPayload(payload, config(url))).toMatchObject({ outcome: 'rejected', status, detail: error });
  });

  it('adds the message to the error when the body has one', async () => {
    const url = await serve(json(400, { error: 'validation_failed', message: '/Location/Latitude must be <= 90' }));
    expect(await sendPayload(payload, config(url))).toMatchObject({
      outcome: 'rejected',
      status: 400,
      detail: 'validation_failed: /Location/Latitude must be <= 90',
    });
  });

  it('reports 429 as rate_limited with the Retry-After value', async () => {
    const url = await serve(json(429, { error: 'rate_limited', retry_after_seconds: 30 }, { 'retry-after': '30' }));
    expect(await sendPayload(payload, config(url))).toMatchObject({
      outcome: 'rate_limited',
      status: 429,
      detail: 'Retry-After: 30',
    });
  });

  it('reports a server that never answers as failed with the timeout', async () => {
    const url = await serve(() => {});
    expect(await sendPayload(payload, config(url, 100))).toMatchObject({
      outcome: 'failed',
      detail: 'timeout after 100 ms',
    });
  });

  it('reports a completed non-JSON error body as rejected with the status text', async () => {
    const url = await serve((_req, res) => {
      res.writeHead(502, { 'content-type': 'text/html' });
      res.end('<html>bad gateway</html>');
    });
    expect(await sendPayload(payload, config(url))).toMatchObject({ outcome: 'rejected', status: 502, detail: 'Bad Gateway' });
  });

  it('reports a timeout while reading an error body as failed, not rejected', async () => {
    const url = await serve((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.write('{"error":');
    });
    const result = await sendPayload(payload, config(url, 200));
    expect(result).toMatchObject({ outcome: 'failed', detail: 'timeout after 200 ms' });
    expect(result.status).toBeUndefined();
  });

  it('reports a 202 with a malformed body as failed', async () => {
    const url = await serve((_req, res) => {
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end('not json');
    });
    const result = await sendPayload(payload, config(url));
    expect(result.outcome).toBe('failed');
    expect(result.jobId).toBeUndefined();
  });

  it.each([
    ['a numeric', { job_id: 123 }],
    ['an object', { job_id: { id: 'tive-1' } }],
    ['an empty', { job_id: '' }],
    ['a missing', { status: 'accepted' }],
    ['a null body and no', null],
  ])('reports a 202 with %s job_id as failed', async (_name, body) => {
    const url = await serve(json(202, body));
    const result = await sendPayload(payload, config(url));
    expect(result).toMatchObject({ outcome: 'failed', detail: 'invalid response: job_id is not a string' });
    expect(result.jobId).toBeUndefined();
  });

  it('refuses a redirect and never sends the key to the redirect target', async () => {
    const received: IncomingMessage['headers'][] = [];
    const other = createServer((req, res) => {
      received.push(req.headers);
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ job_id: 'tive-stolen' }));
    });
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    try {
      const target = `http://127.0.0.1:${(other.address() as AddressInfo).port}/collect`;
      const url = await serve((_req, res) => {
        res.writeHead(307, { location: target });
        res.end();
      });
      const result = await sendPayload(payload, config(url));
      expect(result.outcome).toBe('failed');
      expect(result.detail).toContain('redirect');
      expect(received).toEqual([]);
    } finally {
      other.closeAllConnections();
      await new Promise((resolve) => other.close(resolve));
    }
  });

  it('reports a refused connection as failed', async () => {
    const url = await serve(json(202, {}));
    server!.close();
    server = undefined;
    const result = await sendPayload(payload, config(url));
    expect(result.outcome).toBe('failed');
    expect(result.status).toBeUndefined();
    expect(result.detail).toContain('ECONNREFUSED');
  });

  it.each([
    ['', '/api/webhook/tive'],
    ['/', '/api/webhook/tive'],
    ['/ingest', '/ingest/api/webhook/tive'],
    ['/ingest/', '/ingest/api/webhook/tive'],
  ])('posts to the webhook under API_URL ending with %j', async (suffix, path) => {
    const url = await serve(json(202, { job_id: 'tive-1' }));
    await sendPayload(payload, config(`${url}${suffix}`));
    expect(requests[0]!.url).toBe(path);
  });
});

describe('sendPayload with a batch stop signal', () => {
  it('cancels a request still in flight when the batch reaches its limit', async () => {
    const url = await serve(() => {});
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    const result = await sendPayload(payload, config(url, 5000), stop.signal);
    expect(result).toMatchObject({ outcome: 'failed', detail: 'not finished: stopped at the batch limit' });
    expect(result.durationMs).toBeLessThan(1000);
  });
});
