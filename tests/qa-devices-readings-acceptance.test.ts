import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { AUTH, SENDER_PASSWORD } from './auth-header.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { AppConfig, SendResponse } from '../src/api-types.js';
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

const inject = (method: 'GET' | 'POST', url: string, payload?: object) =>
  app!.inject({ method, url, headers: AUTH, ...(payload ? { payload } : {}) });

async function submit(overrides: Record<string, string> = {}, preset = '') {
  const response = await inject('POST', '/api/send', { values: { ...FORM_DEFAULTS, ...overrides }, preset });
  expect(response.statusCode).toBe(200);
  return response.json<SendResponse>();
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

describe('sender sends unchecked input and relays the stored result', () => {
  it('TC-17: a blank device ID, latitude abc, latitude 95 and Celsius abc are sent unchanged and the API 400 is returned', async () => {
    await sender();

    const results = [
      await submit({ deviceId: '' }),
      await submit({ latitude: 'abc' }),
      await submit({ latitude: '95' }),
      await submit({ temperatureC: 'abc', deviceId: '' }),
    ];

    expect(posted).toHaveLength(4);
    expect(posted[0]!.body.DeviceId).toBe('');
    expect(posted[1]!.body.Location?.Latitude).toBe('abc');
    expect(posted[2]!.body.Location?.Latitude).toBe(95);
    expect(posted[3]!.body.Temperature).toEqual({ Celsius: 'abc', Fahrenheit: null });
    expect(posted[3]!.raw).not.toContain('NaN');
    for (const { result } of results) expect(result).toMatchObject({ outcome: 'rejected', status: 400 });
    expect(results[2]!.result.detail).toBe('validation_failed: /Location/Latitude must be <= 90');
  });

  it('TC-18: after a 202 the job, its stored reading with the PAXAFE JSON and the latest readings are relayed, fetched with the key', async () => {
    await sender();

    const { result } = await submit();
    expect(result).toMatchObject({ outcome: 'accepted', status: 202 });
    const jobId = jobIdOf(posted[0]!.body);
    expect(result.jobId).toBe(jobId);

    const job = await inject('GET', `/api/jobs/${jobId}`);
    expect(job.json()).toMatchObject({ state: 'completed', outcome: 'stored', reading_uuid: READING_UUID, device_uuid: DEVICE_UUID });
    const reading = await inject('GET', `/api/readings/${READING_UUID}`);
    expect(reading.body).toContain('qa-sensor-json');
    expect(reading.body).toContain('qa-location-json');
    const latest = await inject('GET', '/api/readings');
    expect(latest.json()).toEqual({ readings: [READING] });

    expect(gets.map((request) => request.url)).toEqual([`/api/jobs/${jobId}`, `/api/readings/${READING_UUID}`, '/api/readings?limit=10']);
    expect(gets.every((request) => request.key === API_KEY)).toBe(true);
    for (const response of [job, reading, latest]) expect(response.body).not.toContain(API_KEY);
  });

  it('TC-19: the Timestamp field sets EntryTimeEpoch, and a second send with the same timestamp gets the same job', async () => {
    await sender();

    const first = await submit({ timestampMs: '1766491200000' });
    const second = await submit({ timestampMs: '1766491200000' });

    expect(posted.map((request) => request.body.EntryTimeEpoch)).toEqual([1766491200000, 1766491200000]);
    expect(posted[0]!.body.EntryTimeUtc).toBe('2025-12-23T12:00:00Z');
    expect(second.result.jobId).toBe(first.result.jobId);
    expect(first.result.jobId).toBe(jobIdOf(posted[0]!.body));
  });

  it('TC-20: Resend posts the exact JSON again', async () => {
    await sender();

    const first = await submit({ deviceName: 'qa "quoted" & <name>' });
    expect(first.body).toBe(posted[0]!.raw);

    const resent = await inject('POST', '/api/resend', { body: first.body });

    expect(resent.statusCode).toBe(200);
    expect(posted).toHaveLength(2);
    expect(posted[1]!.raw).toBe(posted[0]!.raw);
    expect(resent.json<SendResponse>().result.jobId).toBe(first.result.jobId);
  });

  it('TC-21: each preset is described with its values and sends them', async () => {
    await sender();

    const { presets } = (await inject('GET', '/api/config')).json<AppConfig>();
    const expectations: Record<string, [string, string, Partial<Record<keyof typeof FORM_DEFAULTS, string>>]> = {
      'valid-cold-chain': ['Valid cold chain', 'stored', { latitude: '40.810562' }],
      'zero-readings': ['Zero readings', 'stored', { temperatureC: '0' }],
      'fractional-accuracy-battery': ['Fractional accuracy and battery (rounded)', 'stored', { batteryPct: '87.5' }],
      'seconds-timestamp': ['Seconds timestamp', '400', { timestampMs: '1766491200' }],
      'invalid-coordinates': ['Invalid coordinates', '400', { latitude: '95' }],
    };
    const sent: Record<string, Posted> = {};
    const results: Record<string, SendResponse['result']> = {};
    for (const [name, [label, expects, filled]] of Object.entries(expectations)) {
      const preset = presets.find((item) => item.name === name)!;
      expect(preset.label).toBe(label);
      expect(preset.expects).toContain(expects);
      expect(preset.values).toMatchObject(filled);
      results[name] = (await submit(preset.values, name)).result;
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
    expect(results['seconds-timestamp']).toMatchObject({ outcome: 'rejected', status: 400 });
    expect(sent['invalid-coordinates']!.body.Location?.Latitude).toBe(95);
    expect(results['invalid-coordinates']).toMatchObject({ outcome: 'rejected', status: 400 });
    for (const name of ['valid-cold-chain', 'zero-readings', 'fractional-accuracy-battery']) {
      expect(results[name], name).toMatchObject({ outcome: 'accepted', status: 202 });
    }
  });

  it('TC-22: a failing job lookup or readings list still leaves the webhook result, with a short reason', async () => {
    await sender({
      job: () => [401, { error: 'unauthorized' }],
      readings: () => [503, { error: 'service_unavailable' }],
    });

    const { result } = await submit();
    expect(result).toMatchObject({ outcome: 'accepted', status: 202 });

    const job = await inject('GET', `/api/jobs/${result.jobId}`);
    expect(job.statusCode).toBe(502);
    expect(job.json()).toEqual({ error: '401 unauthorized' });
    const latest = await inject('GET', '/api/readings');
    expect(latest.statusCode).toBe(502);
    expect(latest.json()).toEqual({ error: '503 service_unavailable' });
  });
});
