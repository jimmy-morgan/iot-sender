import { writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { run } from '../src/cli.js';
import { makeTempDir, removeTempDirs } from './temp-dirs.js';

let server: Server | undefined;

afterEach(async () => {
  await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
  server = undefined;
  removeTempDirs();
});

async function apiAnswering(
  status: (body: { DeviceId?: string }) => number,
  jobId: (body: { DeviceId?: string }) => unknown = () => 'tive-1',
): Promise<string> {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const parsed = JSON.parse(body);
      const code = status(parsed);
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(code === 202 ? { status: 'accepted', job_id: jobId(parsed) } : { error: 'validation_failed' }));
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function payloadFile(): string {
  const path = join(makeTempDir(), 'payloads.json');
  writeFileSync(
    path,
    JSON.stringify({
      payloads: [
        { name: 'Good', payload: { DeviceId: 'good', EntryTimeEpoch: 1 } },
        { name: 'Bad', payload: { DeviceId: 'bad', EntryTimeEpoch: 2 } },
      ],
    }),
  );
  return path;
}

async function runCli(argv: string[], env: Record<string, string | undefined>) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run({ argv, env, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const env = (API_URL: string) => ({ API_URL, TIVE_API_KEY: 'secret-key', REQUEST_TIMEOUT_MS: '2000' });

describe('cli', () => {
  it('exits 0 when every payload is accepted', async () => {
    const url = await apiAnswering(() => 202);
    const result = await runCli(['--file', payloadFile()], env(url));
    expect(result.code).toBe(0);
    expect(result.out).toContain('Succeeded: 2   Rejected: 0   Rate-limited: 0   Failed: 0');
  });

  it('keeps going and exits 1 when any payload is not accepted', async () => {
    const url = await apiAnswering((body) => (body.DeviceId === 'good' ? 202 : 400));
    const result = await runCli(['--file', payloadFile()], env(url));
    expect(result.code).toBe(1);
    expect(result.out).toContain('[1/2] accepted 202 tive-1');
    expect(result.out).toContain('[2/2] rejected 400 validation_failed');
    expect(result.out).toContain('Succeeded: 1   Rejected: 1');
    expect(result.out).not.toContain('secret-key');
  });

  it('reports a non-string job_id as failed and still renders the summary', async () => {
    const url = await apiAnswering(
      () => 202,
      (body) => (body.DeviceId === 'good' ? 123 : 'tive-2'),
    );
    const result = await runCli(['--file', payloadFile()], env(url));
    expect(result.code).toBe(1);
    expect(result.out).toContain('[1/2] failed invalid response: job_id is not a string');
    expect(result.out).toContain('[2/2] accepted 202 tive-2');
    expect(result.out).toContain('Succeeded: 1   Rejected: 0   Rate-limited: 0   Failed: 1');
  });

  it('exits 1 with the config error on stderr', async () => {
    const result = await runCli([], { API_URL: 'http://localhost:3000' });
    expect(result.code).toBe(1);
    expect(result.err).toContain('TIVE_API_KEY');
  });

  it.each([
    ['an unknown option', ['--bogus']],
    ['--file without a path', ['--file']],
    ['a positional argument', ['extra']],
  ])('exits 1 for %s without sending anything', async (_name, argv) => {
    let requests = 0;
    const url = await apiAnswering(() => {
      requests++;
      return 202;
    });
    const result = await runCli(argv, env(url));
    expect(result.code).toBe(1);
    expect(result.err).not.toBe('');
    expect(requests).toBe(0);
  });

  it('exits 1 for a payload file of the wrong shape', async () => {
    const path = join(makeTempDir(), 'bad.json');
    writeFileSync(path, '[]');
    const result = await runCli(['--file', path], env('http://localhost:3000'));
    expect(result.code).toBe(1);
    expect(result.err).toContain('payloads');
  });

  it('finds the bundled sample file from any working directory', async () => {
    const cwd = process.cwd();
    process.chdir(makeTempDir('iot-sender-cwd-'));
    try {
      const url = await apiAnswering(() => 202);
      const result = await runCli([], env(url));
      expect(result.out).toContain('Sending 13 payloads');
    } finally {
      process.chdir(cwd);
    }
  });
});
