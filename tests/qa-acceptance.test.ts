import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { run } from '../src/cli.js';

const samples: { name: string; payload: unknown }[] = JSON.parse(
  readFileSync(new URL('../data/sample-tive-payloads.json', import.meta.url), 'utf8'),
).payloads;

type Reply = (res: ServerResponse) => void;

let server: Server | undefined;
const received: { url?: string; headers: IncomingMessage['headers']; body: unknown }[] = [];

async function api(replyFor: (index: number) => Reply): Promise<string> {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      received.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
      replyFor(received.length - 1)(res);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const json =
  (status: number, body: unknown, headers: Record<string, string> = {}): Reply =>
  (res) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

async function runCli(url: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run({
    argv: [],
    env: { API_URL: url, TIVE_API_KEY: 'qa-sender-key', REQUEST_TIMEOUT_MS: '300' },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

afterEach(async () => {
  received.length = 0;
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
  server = undefined;
});

describe('mock Tive sender acceptance', () => {
  it('TC-21: posts every inner sample payload with the API key and exits 0 when all are accepted', async () => {
    const url = await api((index) => json(202, { status: 'accepted', job_id: `tive-qa-${index}` }));
    const result = await runCli(url);

    expect(result.code).toBe(0);
    expect(received).toHaveLength(samples.length);
    received.forEach((request, index) => {
      expect(request.url).toBe('/api/webhook/tive');
      expect(request.headers['x-api-key']).toBe('qa-sender-key');
      expect(request.headers['content-type']).toBe('application/json');
      expect(request.body).toEqual(samples[index]!.payload);
    });
    expect(result.out).toContain(`[${samples.length}/${samples.length}] accepted 202 tive-qa-${samples.length - 1}`);
    expect(result.out).toContain(`Succeeded: ${samples.length}   Rejected: 0   Rate-limited: 0   Failed: 0`);
    expect(result.out).not.toContain('qa-sender-key');
  });

  it('TC-22: keeps sending after a rejection, a rate limit and a timeout, then prints the summary and exits 1', async () => {
    const url = await api((index) => {
      if (index === 1) return json(400, { error: 'validation_failed', message: 'bad' });
      if (index === 2) return json(429, { error: 'rate_limited', retry_after_seconds: 7 }, { 'retry-after': '7' });
      if (index === 3) return () => {};
      return json(202, { status: 'accepted', job_id: `tive-qa-${index}` });
    });
    const result = await runCli(url);

    expect(result.code).toBe(1);
    expect(received).toHaveLength(samples.length);
    expect(result.out).toContain(`[2/${samples.length}] rejected 400 validation_failed`);
    expect(result.out).toContain(`[3/${samples.length}] rate_limited 429 Retry-After: 7`);
    expect(result.out).toContain(`[4/${samples.length}] failed timeout after 300 ms`);
    expect(result.out).toContain(`[${samples.length}/${samples.length}] accepted 202`);

    const table = result.out.split('\n').filter((line) => line.startsWith('|'));
    expect(table).toHaveLength(samples.length + 2);
    expect(table[2]).toContain(`| ${samples[0]!.name} `);
    expect(table[3]).toMatch(/\| rejected +\| 400 +\| validation_failed /);
    expect(table[5]).toMatch(/\| failed +\| — +\| timeout after 300 ms /);
    expect(result.out).toContain(`Succeeded: ${samples.length - 3}   Rejected: 1   Rate-limited: 1   Failed: 1`);
  });
});
