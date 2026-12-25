import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AUTH, followRedirect, SENDER_PASSWORD } from './auth-header.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { FORM_DEFAULTS } from '../src/mock-tive.js';

const API_KEY = 'qa-iot-2-sender-key';
const DEVICE_UUID = '019b4f2e-0000-7000-8000-0000000002d4';
const READING_UUID = '019b4f2e-0000-7000-8000-000000007c1a';

/** The fields of a sent Tive payload these cases read. */
interface Payload {
  [key: string]: unknown;
  DeviceId?: unknown;
  EntryTimeEpoch?: unknown;
  Location?: { Latitude?: unknown };
}
interface Posted {
  raw: string;
  body: Payload;
}
interface Fake {
  webhook?: (body: Payload) => [number, unknown];
  job?: () => [number, unknown];
  readings?: () => [number, unknown];
}

let server: Server | undefined;
let app: Awaited<ReturnType<typeof buildApp>> | undefined;
const posted: Posted[] = [];
const gets: { url?: string; key?: string | string[] }[] = [];

const jobIdOf = (body: Payload) =>
  `tive-${createHash('sha256').update(`${body.DeviceId}|${body.EntryTimeEpoch}`).digest('hex')}`;

const READING = {
  uuid: READING_UUID,
  timestamp: 1_766_491_200_000,
  temperature: 5,
  latitude: 40.810562,
  longitude: -73.879285,
  location: { type: 'Point', coordinates: [-73.879285, 40.810562] },
  device: { uuid: DEVICE_UUID, imei: '863257063350583', name: 'QA-STORED' },
  payloads: {
    tive_payload: null,
    paxafe_sensor: { device_id: 'QA-STORED', temperature: 5, qa_marker: 'qa-sensor-json' },
    paxafe_location: { latitude: 40.810562, longitude: -73.879285, qa_marker: 'qa-location-json' },
  },
};

/** Validates like the API would for the cases under test: 400 for a bad epoch, coordinate or blank device ID. */
function apiLikeWebhook(body: Payload): [number, unknown] {
  if (typeof body.DeviceId !== 'string' || body.DeviceId === '') {
    return [400, { error: 'validation_failed', message: '/DeviceId must NOT have fewer than 1 characters' }];
  }
  if (typeof body.EntryTimeEpoch !== 'number' || body.EntryTimeEpoch < 1e12) {
    return [400, { error: 'validation_failed', message: '/EntryTimeEpoch must be >= 1000000000000' }];
  }
  const latitude = body.Location?.Latitude;
  if (typeof latitude !== 'number') return [400, { error: 'validation_failed', message: '/Location/Latitude must be number' }];
  if (latitude > 90) return [400, { error: 'validation_failed', message: '/Location/Latitude must be <= 90' }];
  return [202, { status: 'accepted', job_id: jobIdOf(body) }];
}

async function fakeApi(fake: Fake = {}): Promise<string> {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const reply = ([status, body]: [number, unknown]) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const url = req.url ?? '';
      if (req.method === 'POST' && url === '/api/webhook/tive') {
        const body = JSON.parse(raw);
        posted.push({ raw, body });
        return reply((fake.webhook ?? apiLikeWebhook)(body));
      }
      gets.push({ url, key: req.headers['x-api-key'] });
      if (url.startsWith('/api/jobs/')) {
        const jobId = url.slice('/api/jobs/'.length);
        return reply(
          fake.job?.() ?? [
            200,
            { job_id: jobId, state: 'completed', outcome: 'stored', device_uuid: DEVICE_UUID, reading_uuid: READING_UUID },
          ],
        );
      }
      if (url === `/api/readings/${READING_UUID}`) return reply([200, READING]);
      if (url.startsWith('/api/readings?')) return reply(fake.readings?.() ?? [200, { readings: [READING] }]);
      return reply([404, { error: 'not_found' }]);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function sender(fake: Fake = {}) {
  const apiUrl = await fakeApi(fake);
  app = await buildApp(
    loadConfig({ HOST: '127.0.0.1', PORT: '3001', API_URL: apiUrl, API_KEY: API_KEY, SENDER_PASSWORD, REQUEST_TIMEOUT_MS: '2000' }),
  );
}

async function post(url: string, fields: Record<string, string>) {
  const response = await app!.inject({
    method: 'POST',
    url,
    headers: { ...AUTH, 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams(fields).toString(),
  });
  return followRedirect(app!, response);
}

const submit = (overrides: Record<string, string> = {}) => post('/send', { ...FORM_DEFAULTS, ...overrides });

function unescapeHtml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

/** The rendered value of a form field, visible or hidden. */
function field(html: string, name: string): string {
  const match = new RegExp(`name="${name}" value="([^"]*)"`).exec(html);
  if (!match) throw new Error(`no ${name} field`);
  return unescapeHtml(match[1]!);
}

afterEach(async () => {
  posted.length = 0;
  gets.length = 0;
  await app?.close();
  app = undefined;
  server?.closeAllConnections();
  await new Promise((resolve) => server?.close(resolve) ?? resolve(undefined));
  server = undefined;
});

describe('sender form sends unchecked input and shows the stored result', () => {
  it('TC-17: a blank device ID, latitude abc, latitude 95 and Celsius abc are sent unchanged and the API 400 is shown', async () => {
    await sender();

    const blankId = await submit({ deviceId: '' });
    const textLatitude = await submit({ latitude: 'abc' });
    const outOfRange = await submit({ latitude: '95' });
    const textCelsius = await submit({ temperatureC: 'abc', deviceId: '' });

    expect(posted).toHaveLength(4);
    expect(posted[0]!.body.DeviceId).toBe('');
    expect(posted[1]!.body.Location?.Latitude).toBe('abc');
    expect(posted[2]!.body.Location?.Latitude).toBe(95);
    expect(posted[3]!.body.Temperature).toEqual({ Celsius: 'abc', Fahrenheit: null });
    expect(posted[3]!.raw).not.toContain('NaN');

    for (const page of [blankId, textLatitude, outOfRange, textCelsius]) {
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain('rejected · 400');
      expect(page.body).not.toContain('Required');
      expect(page.body).not.toContain('Must be a number');
    }
    expect(outOfRange.body).toContain('validation_failed: /Location/Latitude must be &lt;= 90');
  });

  it('TC-18: after a 202 the page shows stored with the PAXAFE JSON and lists the latest stored readings, fetched with the key', async () => {
    await sender();

    const page = await submit();

    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('accepted · 202');
    expect(page.body).toContain(`stored · reading ${READING_UUID} · device ${DEVICE_UUID}`);
    expect(page.body).toContain('PAXAFE sensor');
    expect(page.body).toContain('qa-sensor-json');
    expect(page.body).toContain('PAXAFE location');
    expect(page.body).toContain('qa-location-json');
    expect(page.body).toContain('Latest stored readings');
    expect(page.body).toContain('QA-STORED (863257063350583) · 2025-12-23T12:00:00Z · 5 °C · 40.810562, -73.879285');

    const jobId = jobIdOf(posted[0]!.body);
    expect(gets.map((request) => request.url)).toEqual(
      expect.arrayContaining([`/api/jobs/${jobId}`, `/api/readings/${READING_UUID}`, '/api/readings?limit=10']),
    );
    expect(gets.every((request) => request.key === API_KEY)).toBe(true);
    expect(page.body).not.toContain(API_KEY);
  });

  it('TC-19: the Timestamp field sets EntryTimeEpoch, and a second send with the same timestamp shows the duplicate-job message', async () => {
    await sender();

    const first = await submit({ timestampMs: '1766491200000' });
    const second = await submit({ timestampMs: '1766491200000', seenJobs: field(first.body, 'seenJobs') });

    expect(posted.map((request) => request.body.EntryTimeEpoch)).toEqual([1766491200000, 1766491200000]);
    expect(posted[0]!.body.EntryTimeUtc).toBe('2025-12-23T12:00:00Z');
    const jobId = jobIdOf(posted[0]!.body);
    expect(first.body).toContain(`stored · reading ${READING_UUID}`);
    expect(second.body).toContain(`Job ID: ${jobId}`);
    expect(second.body).toContain('Duplicate: same job as the previous send, nothing new stored');
    expect(second.body).not.toContain('stored · reading');
  });

  it('TC-20: Resend last payload posts the exact JSON again and shows the duplicate-job message', async () => {
    await sender();

    const first = await submit({ deviceName: 'qa "quoted" & <name>' });
    expect(first.body).toContain('Resend last payload');
    const lastBody = field(first.body, 'lastBody');
    expect(lastBody).toBe(posted[0]!.raw);

    const resent = await post('/resend', { ...FORM_DEFAULTS, lastBody, seenJobs: field(first.body, 'seenJobs') });

    expect(posted).toHaveLength(2);
    expect(posted[1]!.raw).toBe(posted[0]!.raw);
    expect(resent.statusCode).toBe(200);
    expect(resent.body).toContain('Duplicate: same job as the previous send, nothing new stored');
  });

  it('TC-21: each preset fills the form, says what it expects, and sends its values', async () => {
    await sender();

    const expectations: Record<string, [string, string, string]> = {
      'valid-cold-chain': ['Valid cold chain', 'stored', 'latitude'],
      'zero-readings': ['Zero readings', 'stored', 'temperatureC" value="0'],
      'fractional-accuracy-battery': ['Fractional accuracy and battery (rounded)', 'stored', 'batteryPct" value="87.5'],
      'seconds-timestamp': ['Seconds timestamp', '400', 'timestampMs" value="1766491200'],
      'invalid-coordinates': ['Invalid coordinates', '400', 'latitude" value="95'],
    };
    const sent: Record<string, Posted> = {};
    const pages: Record<string, string> = {};
    for (const [name, [label, expects, filled]] of Object.entries(expectations)) {
      const form = await app!.inject({ method: 'GET', url: `/?preset=${name}`, headers: AUTH });
      expect(form.statusCode).toBe(200);
      expect(form.body).toContain(`<a href="/?preset=${name}">${label}</a>`);
      expect(form.body).toMatch(new RegExp(`Preset: ${label.replace(/[()]/g, '\\$&')}\\. Expects [^<]*${expects}`));
      expect(form.body).toContain(`name="${filled}"`);

      const fields = Object.fromEntries(Object.keys(FORM_DEFAULTS).map((key) => [key, field(form.body, key)]));
      pages[name] = (await post('/send', { ...fields, preset: field(form.body, 'preset') })).body;
      sent[name] = posted.at(-1)!;
    }

    expect(sent['zero-readings']!.body).toMatchObject({
      Temperature: { Celsius: 0, Fahrenheit: 32 },
      Humidity: { Percentage: 0 },
      Light: { Lux: 0 },
    });
    expect(sent['fractional-accuracy-battery']!.body).toMatchObject({
      Battery: { Percentage: 87.5 },
      Location: { Accuracy: { Meters: 0.4 } },
    });
    expect(sent['seconds-timestamp']!.body.EntryTimeEpoch).toBe(1766491200);
    expect(pages['seconds-timestamp']).toContain('rejected · 400');
    expect(sent['invalid-coordinates']!.body.Location?.Latitude).toBe(95);
    expect(pages['invalid-coordinates']).toContain('rejected · 400');
    for (const name of ['valid-cold-chain', 'zero-readings', 'fractional-accuracy-battery']) {
      expect(pages[name], name).toContain('stored · reading');
    }
  });

  it('TC-22: a failing job lookup or readings list still shows the webhook result with a short unavailable note', async () => {
    await sender({
      job: () => [401, { error: 'unauthorized' }],
      readings: () => [503, { error: 'service_unavailable' }],
    });

    const page = await submit();

    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('accepted · 202');
    expect(page.body).toContain('Result unavailable: 401 unauthorized');
    expect(page.body).toContain('Readings unavailable: 503 service_unavailable');
  });
});
