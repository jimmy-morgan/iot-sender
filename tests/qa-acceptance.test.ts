import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AUTH, followRedirect, SENDER_PASSWORD } from './auth-header.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { FORM_DEFAULTS } from '../src/mock-tive.js';

type Reply = (res: ServerResponse) => void;
interface SentPayload {
  DeviceId?: unknown;
  DeviceName?: unknown;
  EntryTimeEpoch: number;
  Temperature?: { Celsius?: number | null } | null;
  Humidity?: unknown;
  Battery?: unknown;
  Location?: unknown;
}
type Received = { url?: string; headers: IncomingMessage['headers']; body: SentPayload };

const API_KEY = 'qa-sender-form-key';
let server: Server | undefined;
let app: Awaited<ReturnType<typeof buildApp>> | undefined;
const received: Received[] = [];

async function api(replyFor: (index: number) => Reply): Promise<string> {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      // The sender also reads the API's inspection endpoints; only webhook posts are under test here.
      if (req.method !== 'POST') return json(404, { error: 'not_found' })(res);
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

async function sender(apiUrl: string, timeoutMs = 2000) {
  const config = loadConfig({
    HOST: '127.0.0.1',
    PORT: '3001',
    API_URL: apiUrl,
    API_KEY: API_KEY,
    SENDER_PASSWORD,
    REQUEST_TIMEOUT_MS: String(timeoutMs),
  });
  app = await buildApp(config);
  return app;
}

function form(overrides: Record<string, string> = {}): string {
  const defaults = Object.fromEntries(Object.entries(FORM_DEFAULTS).map(([key, value]) => [key, String(value ?? '')]));
  return new URLSearchParams({ ...defaults, ...overrides }).toString();
}

async function submit(overrides: Record<string, string> = {}) {
  const response = await app!.inject({
    method: 'POST',
    url: '/send',
    headers: { ...AUTH, 'content-type': 'application/x-www-form-urlencoded' },
    payload: form(overrides),
  });
  return followRedirect(app!, response);
}

afterEach(async () => {
  received.length = 0;
  await app?.close();
  app = undefined;
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
  server = undefined;
});

describe('mock Tive sender web form acceptance', () => {
  it('TC-21: the public form shows the defaults and a submit sends one generated Tive reading with the key', async () => {
    const url = await api((index) => json(202, { status: 'accepted', job_id: `tive-qa-${index}` }));
    await sender(url);

    const page = await app!.inject({ method: 'GET', url: '/', headers: AUTH });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    for (const value of ['863257063350583', 'A571992', '40.810562', '-73.879285']) {
      expect(page.body).toContain(value);
    }
    expect(page.body).not.toContain(API_KEY);

    const before = Date.now();
    const response = await submit();
    const after = Date.now();

    expect(received).toHaveLength(1);
    const [request] = received;
    expect(request!.url).toBe('/api/webhook/tive');
    expect(request!.headers['x-api-key']).toBe(API_KEY);
    expect(request!.headers['content-type']).toContain('application/json');
    expect(request!.body).toMatchObject({
      DeviceId: '863257063350583',
      DeviceName: 'A571992',
      Temperature: { Celsius: 5 },
      Humidity: { Percentage: 38.7 },
      Battery: { Percentage: 65 },
      Location: { Latitude: 40.810562, Longitude: -73.879285 },
    });
    expect(request!.body.EntryTimeEpoch).toBeGreaterThanOrEqual(before);
    expect(request!.body.EntryTimeEpoch).toBeLessThanOrEqual(after);

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('accepted');
    expect(response.body).toContain('202');
    expect(response.body).toContain('tive-qa-0');
    expect(response.body).toContain(String(request!.body.EntryTimeEpoch));
    expect(response.body).not.toContain(API_KEY);
  });

  it('TC-21: an API_URL path prefix is kept in the webhook URL', async () => {
    const url = await api(() => json(202, { status: 'accepted', job_id: 'tive-qa-prefix' }));
    await sender(`${url}/ingest`);
    await submit();
    expect(received[0]!.url).toBe('/ingest/api/webhook/tive');
  });

  it('TC-22: rejected, rate-limited and timed-out sends are shown on the page instead of failing the request', async () => {
    const url = await api((index) => {
      if (index === 0) return json(400, { error: 'validation_failed', message: '/Location/Latitude must be <= 90' });
      if (index === 1) return json(401, { error: 'unauthorized' });
      if (index === 2) return json(429, { error: 'rate_limited', retry_after_seconds: 7 }, { 'retry-after': '7' });
      return () => {};
    });
    await sender(url, 300);

    const rejected = await submit();
    expect(rejected.statusCode).toBe(200);
    expect(rejected.body).toContain('rejected');
    expect(rejected.body).toContain('400');
    expect(rejected.body).toContain('validation_failed');
    expect(rejected.body).toContain('/Location/Latitude');
    expect(rejected.body).not.toContain('must be <= 90');

    const unauthorized = await submit();
    expect(unauthorized.statusCode).toBe(200);
    expect(unauthorized.body).toContain('rejected');
    expect(unauthorized.body).toContain('unauthorized');

    const limited = await submit();
    expect(limited.statusCode).toBe(200);
    expect(limited.body).toContain('rate_limited');
    expect(limited.body).toContain('Retry-After: 7');

    const timedOut = await submit();
    expect(timedOut.statusCode).toBe(200);
    expect(timedOut.body).toContain('failed');
    expect(timedOut.body).toContain('timeout after 300 ms');

    expect(received).toHaveLength(4);
  });

  it('TC-24: nothing is checked; blanks send null, zeros stay zero and out-of-range values are sent unchanged', async () => {
    const url = await api((index) => json(202, { status: 'accepted', job_id: `tive-qa-${index}` }));
    await sender(url);

    const unchecked = await submit({ latitude: '', temperatureC: 'warm' });
    expect(unchecked.statusCode).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0]!.body.Temperature).toEqual({ Celsius: 'warm', Fahrenheit: null });
    expect(received[0]!.body.Location).toMatchObject({ Latitude: null });
    received.length = 0;

    const sent = await submit({
      deviceId: '86325706335058',
      deviceName: '<script>qa</script>',
      temperatureC: '',
      humidityPct: '0',
      batteryPct: '  ',
      latitude: '95',
    });
    expect(sent.statusCode).toBe(200);
    expect(received).toHaveLength(1);
    const { body } = received[0]!;
    expect(body.DeviceId).toBe('86325706335058');
    expect(body.DeviceName).toBe('<script>qa</script>');
    expect(body.Temperature?.Celsius ?? null).toBeNull();
    expect(body.Humidity).toEqual({ Percentage: 0 });
    expect(body.Battery).toBeNull();
    expect(body.Location).toMatchObject({ Latitude: 95, Longitude: -73.879285 });
    expect(sent.body).not.toContain('<script>qa</script>');
  });
});
