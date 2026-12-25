import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
// Inside node_modules so the compiled server resolves its packages as dist/ would.
const outDir = `${root}node_modules/.cache/sender-${randomUUID()}`;

let api: Server;
let apiPort: number;

beforeAll(async () => {
  execFileSync(process.execPath, [`${root}node_modules/typescript/bin/tsc`, '-p', 'tsconfig.build.json', '--outDir', outDir], {
    cwd: root,
  });
  api = createServer((request, response) => {
    // `/hang` never answers, so the sender's in-flight request keeps app.close() waiting.
    if (request.url?.startsWith('/hang')) return;
    setTimeout(() => {
      response.writeHead(202, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ status: 'accepted', job_id: `tive-${'a'.repeat(64)}` }));
    }, 300);
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  apiPort = (api.address() as AddressInfo).port;
}, 60_000);

afterAll(async () => {
  api.closeAllConnections();
  await new Promise((resolve) => api.close(resolve));
  rmSync(outDir, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function startSender(apiPath = '') {
  const port = await freePort();
  const proc = spawn(process.execPath, [`${outDir}/server.js`], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: String(port),
      API_URL: `http://127.0.0.1:${apiPort}${apiPath}`,
      API_KEY: 'shutdown-test-key',
      SENDER_PASSWORD: 'shutdown-test-password',
      REQUEST_TIMEOUT_MS: '60000',
    },
  });
  const exited = new Promise<number | null>((resolve) => proc.on('exit', resolve));
  await new Promise<void>((resolve) => {
    let stdout = '';
    proc.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.includes('Server listening')) resolve();
    });
  });
  const url = `http://127.0.0.1:${port}`;
  const send = () =>
    fetch(`${url}/send`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(':shutdown-test-password').toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ deviceId: '863257063350583', deviceName: 'A571992', latitude: '40.8', longitude: '-73.8' }),
      // The finished send answers 303 to its result page; following it would need the server that just exited.
      redirect: 'manual',
    });
  const signal = async (...signals: NodeJS.Signals[]) => {
    for (const name of signals) {
      proc.kill(name);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  return { url, send, signal, exited };
}

const refused = (url: string) =>
  fetch(`${url}/health`).then(
    () => false,
    () => true,
  );

describe('server shutdown', () => {
  it.each<NodeJS.Signals>(['SIGTERM', 'SIGINT'])('drains an in-flight request and exits 0 on %s', async (name) => {
    const sender = await startSender();
    const inFlight = sender.send();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await sender.signal(name);

    const response = await inFlight;
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toMatch(/^\/\?result=[0-9a-f-]{36}$/);
    expect(await sender.exited).toBe(0);
    expect(await refused(sender.url)).toBe(true);
  });

  it('still drains and exits 0 when signals repeat during close', async () => {
    const sender = await startSender();
    const inFlight = sender.send();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await sender.signal('SIGTERM', 'SIGTERM', 'SIGINT');

    expect((await inFlight).status).toBe(303);
    expect(await sender.exited).toBe(0);
  });

  it('exits 1 through the guard when close hangs on a request that never finishes', async () => {
    const sender = await startSender('/hang');
    const inFlight = sender.send().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const signaledAt = Date.now();
    await sender.signal('SIGTERM');

    expect(await sender.exited).toBe(1);
    expect(Date.now() - signaledAt).toBeGreaterThanOrEqual(9_000);
    expect(await refused(sender.url)).toBe(true);
    await inFlight;
  }, 20_000);
});
