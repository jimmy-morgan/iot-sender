import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AUTH, SENDER_PASSWORD } from './auth-header.js';
import type { AppConfig, SampleRow, SendResponse, TripResponse } from '../src/api-types.js';
import { buildApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import type { InspectClient, InspectResult, JobStatus, PipelineHealth, Quarantined, Reading } from '../src/inspect.js';
import { buildTivePayload, FORM_DEFAULTS, getPreset, parseForm, PRESETS } from '../src/mock-tive.js';
import { EXPECTATIONS, loadSamples, sampleBody } from '../src/samples.js';
import type { SendResult } from '../src/send.js';
import { TRIP_DEFAULTS } from '../src/trip.js';

const NOW = 1_766_491_200_000;
const JOB_ID = `tive-${'b'.repeat(64)}`;
const DEVICE_UUID = '019b4f2e-0000-7000-8000-0000000002d4';
const READING_UUID = '019b4f2e-0000-7000-8000-000000007c1a';
const QUARANTINE_UUID = '019b4f2e-0000-7000-8000-00000000abcd';
const config: Config = {
  HOST: '127.0.0.1',
  PORT: 3001,
  API_URL: 'http://api.test',
  API_KEY: 'app-test-secret-key',
  SENDER_PASSWORD,
  REQUEST_TIMEOUT_MS: 5000,
};

const PIPELINE: PipelineHealth = {
  status: 'operational',
  components: { api: 'accepting', valkey: 'connected', postgres: 'connected', worker: 'running', worker_last_seen_at: null },
  counts: { received: 3, stored: 2 },
  counted_since: '2026-12-26T00:00:00.000Z',
  stored_total: 2,
  quarantined_total: 1,
  queue: { waiting: 0, active: 0, delayed: 0, failed: 0 },
  latency_ms: { ingest_p95: 4, end_to_end_p95: 40, ingest_samples: 3, end_to_end_samples: 2 },
};

const READING: Reading = {
  uuid: READING_UUID,
  timestamp: NOW,
  temperature: 5,
  latitude: 40.810562,
  longitude: -73.879285,
  location: { type: 'Point', coordinates: [-73.879285, 40.810562] },
  device: { uuid: DEVICE_UUID, imei: '863257063350583', name: 'A571992' },
  payloads: {
    paxafe_sensor: { device_id: 'A571992', temperature: 5 },
    paxafe_location: { latitude: 40.810562, longitude: -73.879285 },
  },
};

const ACCEPTED: SendResult = { outcome: 'accepted', status: 202, jobId: JOB_ID, durationMs: 84 };

const job = (state: JobStatus['state'], fields: Partial<JobStatus> = {}): InspectResult<JobStatus> => ({
  ok: true,
  data: { job_id: JOB_ID, state, outcome: null, ...fields },
});
const STORED = job('completed', { outcome: 'stored', device_uuid: DEVICE_UUID, reading_uuid: READING_UUID });

let clientDir: string;
let app: Awaited<ReturnType<typeof buildApp>> | undefined;

beforeAll(() => {
  clientDir = mkdtempSync(join(tmpdir(), 'sender-client-'));
  mkdirSync(join(clientDir, 'assets'));
  writeFileSync(join(clientDir, 'index.html'), '<!doctype html><div id="root"></div><script type="module" src="/assets/app-abc.js"></script>');
  writeFileSync(join(clientDir, 'assets', 'app-abc.js'), 'console.log(1);');
});

afterAll(() => rmSync(clientDir, { recursive: true, force: true }));

afterEach(async () => {
  await app?.close();
  app = undefined;
});

function stubInspect(overrides: Partial<InspectClient> = {}) {
  return {
    getJob: vi.fn(async (): Promise<InspectResult<JobStatus>> => STORED),
    getReading: vi.fn(async (): Promise<InspectResult<Reading>> => ({ ok: true, data: READING })),
    listReadings: vi.fn(async (): Promise<InspectResult<{ readings: Reading[] }>> => ({
      ok: true,
      data: { readings: [READING] },
    })),
    listShipmentReadings: vi.fn(async (): Promise<InspectResult<{ readings: Reading[] }>> => ({
      ok: true,
      data: { readings: [READING] },
    })),
    listQuarantine: vi.fn(async (): Promise<InspectResult<{ quarantined: Quarantined[] }>> => ({
      ok: true,
      data: { quarantined: [] },
    })),
    getQuarantined: vi.fn(async (): Promise<InspectResult<Quarantined>> => ({ ok: false, detail: '404 not_found' })),
    getPipeline: vi.fn(async (): Promise<InspectResult<PipelineHealth>> => ({ ok: true, data: PIPELINE })),
    replayQuarantined: vi.fn(async (): Promise<SendResult> => ACCEPTED),
    ...overrides,
  };
}

async function start(
  result: SendResult | ((body: string) => SendResult) = ACCEPTED,
  inspect = stubInspect(),
  appConfig: Config = config,
) {
  const sendPayload = vi.fn(async (body: string, _config: Config) =>
    typeof result === 'function' ? result(body) : result,
  );
  let elapsed = 0;
  app = await buildApp(appConfig, {
    sendPayload,
    inspect,
    clientDir,
    now: () => NOW + elapsed,
    sleep: async (ms) => {
      elapsed += ms;
    },
  });
  return { sendPayload, inspect };
}

const get = (url: string, headers: Record<string, string> = AUTH) => app!.inject({ method: 'GET', url, headers });
const post = (url: string, payload: unknown = {}, headers: Record<string, string> = {}) =>
  app!.inject({ method: 'POST', url, headers: { ...AUTH, ...headers }, payload: payload as object });

const send = (values: Record<string, string> = {}, preset = '') =>
  post('/api/send', { values: { ...FORM_DEFAULTS, ...values }, preset });

const sentPayload = (sendPayload: Awaited<ReturnType<typeof start>>['sendPayload'], call = 0) =>
  JSON.parse(sendPayload.mock.calls[call]![0]);

describe('client', () => {
  it('serves the built page with a strict content security policy and no cache', async () => {
    await start();
    const response = await get('/');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.headers['cache-control']).toBe('no-store');
    const csp = String(response.headers['content-security-policy']);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(response.body).not.toContain(config.API_KEY);
  });

  it('serves content-hashed bundles as immutable', async () => {
    await start();
    const response = await get('/assets/app-abc.js');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('answers 503 at / when the client was not built', async () => {
    app = await buildApp(config, { inspect: stubInspect(), clientDir: join(clientDir, 'missing') });
    const response = await get('/');
    expect(response.statusCode).toBe(503);
    expect(response.body).toContain('npm run build');
  });
});

describe('GET /api/pipeline', () => {
  it('relays the API pipeline health, and a lookup failure as 502', async () => {
    await start();
    expect((await get('/api/pipeline')).json()).toEqual(PIPELINE);
    await app!.close();
    await start(ACCEPTED, stubInspect({ getPipeline: vi.fn(async () => ({ ok: false as const, detail: 'timeout after 5000 ms' })) }));
    expect((await get('/api/pipeline')).statusCode).toBe(502);
  });
});

describe('GET /api/status', () => {
  it('reports whether the API answers /ready, behind the password', async () => {
    const checkApi = vi.fn(async () => ({ ready: false, detail: 'no answer yet' }));
    app = await buildApp(config, { inspect: stubInspect(), clientDir, checkApi });
    expect((await get('/api/status')).json()).toEqual({ ready: false, detail: 'no answer yet' });
    expect(checkApi).toHaveBeenCalledWith(config);
    expect((await get('/api/status', {})).statusCode).toBe(401);
  });
});

describe('GET /api/config', () => {
  it('describes the form, presets, trip, samples, limits and links, without the key', async () => {
    await start();
    const response = await get('/api/config');
    expect(response.statusCode).toBe(200);
    const body = response.json<AppConfig>();
    expect(body.target).toBe('http://api.test/api/webhook/tive');
    expect(body.docsUrl).toBe('http://api.test/docs');
    expect(body.queueDashboardUrl).toBeNull();
    expect(body.formDefaults).toEqual(FORM_DEFAULTS);
    expect(body.tripDefaults).toEqual(TRIP_DEFAULTS);
    expect(body.presets.map((preset) => preset.name)).toEqual(Object.keys(PRESETS));
    expect(body.presets.find((preset) => preset.name === 'seconds-timestamp')).toMatchObject({
      label: 'Seconds timestamp',
      values: PRESETS['seconds-timestamp']!.values,
    });
    expect(body.samples).toEqual({ count: 13 });
    expect(body.limits).toMatchObject({ burstDefault: 50, burstMax: 200, maxTripReadings: 50 });
    expect(body.readmeLinks.map((link) => link.href)).toEqual([
      'https://github.com/jimmy-morgan/iot-api#readme',
      'https://github.com/jimmy-morgan/iot-sender#readme',
    ]);
    expect(response.body).not.toContain(config.API_KEY);
  });

  it('links the docs at PUBLIC_API_URL and the queue dashboard when they are set', async () => {
    const dashboard = 'http://localhost:3000/admin/queues/queue/tive-webhooks';
    await start(ACCEPTED, stubInspect(), {
      ...config,
      API_URL: 'http://api:3000',
      PUBLIC_API_URL: 'http://localhost:3000',
      QUEUE_DASHBOARD_URL: dashboard,
    });
    const body = (await get('/api/config')).json<AppConfig>();
    expect(body.docsUrl).toBe('http://localhost:3000/docs');
    expect(body.queueDashboardUrl).toBe(dashboard);
  });

  it('reports a missing samples file instead of failing', async () => {
    app = await buildApp(config, {
      inspect: stubInspect(),
      clientDir,
      loadSamples: () => {
        throw new Error('ENOENT: no such file');
      },
    });
    expect((await get('/api/config')).json<AppConfig>().samples).toEqual({ error: 'ENOENT: no such file' });
  });
});

describe('POST /api/send', () => {
  it('sends the built payload once as compact JSON and answers with the webhook result without following the job', async () => {
    const { sendPayload, inspect } = await start();
    const response = await send();
    expect(response.statusCode).toBe(200);
    expect(sendPayload).toHaveBeenCalledTimes(1);
    const raw = sendPayload.mock.calls[0]![0];
    expect(raw).toBe(JSON.stringify(buildTivePayload(parseForm(FORM_DEFAULTS), NOW)));
    expect(response.json<SendResponse>()).toEqual({ result: ACCEPTED, body: raw });
    expect(inspect.getJob).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, string>, Record<string, unknown>]>([
    ['blank numbers as null', { humidityPct: '', batteryPct: ' ' }, { Humidity: null, Battery: null }],
    ['text as typed', { latitude: 'abc' }, { Location: expect.objectContaining({ Latitude: 'abc' }) }],
    ['the Timestamp field as EntryTimeEpoch', { timestampMs: '1766491200000' }, { EntryTimeEpoch: 1766491200000 }],
  ])('sends %s', async (_name, values, expected) => {
    const { sendPayload } = await start();
    await send(values);
    expect(sentPayload(sendPayload)).toMatchObject(expected);
  });

  it("applies a preset's payload overrides", async () => {
    const preset = getPreset('fractional-accuracy-battery')!;
    const { sendPayload } = await start();
    await send(preset.values, 'fractional-accuracy-battery');
    expect(sentPayload(sendPayload)).toMatchObject({ Location: { Accuracy: { Meters: 0.4 } } });
  });

  it.each(['unknown', 'constructor', 'toString'])('ignores the unknown preset %j', async (preset) => {
    const { sendPayload } = await start();
    const response = await send({}, preset);
    expect(response.statusCode).toBe(200);
    expect(sendPayload.mock.calls[0]![0]).toBe(JSON.stringify(buildTivePayload(parseForm(FORM_DEFAULTS), NOW)));
  });

  it.each<SendResult>([
    { outcome: 'rejected', status: 400, detail: 'validation_failed: /Location/Latitude must be <= 90', durationMs: 3 },
    { outcome: 'rate_limited', status: 429, detail: 'Retry-After: 30', durationMs: 2 },
    { outcome: 'failed', detail: 'timeout after 5000 ms', durationMs: 5000 },
  ])('answers 200 with a $outcome send result', async (result) => {
    await start(result);
    const response = await send();
    expect(response.statusCode).toBe(200);
    expect(response.json<SendResponse>().result).toEqual(result);
  });

  it('fills a missing or malformed body from blanks instead of failing', async () => {
    const { sendPayload } = await start();
    expect((await post('/api/send', { values: 'nope' })).statusCode).toBe(200);
    expect(sentPayload(sendPayload)).toMatchObject({ DeviceId: '', DeviceName: '' });
  });

  it('refuses a body that is not JSON', async () => {
    const { sendPayload } = await start();
    const response = await post('/api/send', 'deviceId=1', { 'content-type': 'application/x-www-form-urlencoded' });
    expect(response.statusCode).toBe(415);
    expect(sendPayload).not.toHaveBeenCalled();
  });
});

describe('POST /api/resend', () => {
  it('posts the body byte for byte', async () => {
    const { sendPayload } = await start();
    const body = '{"DeviceId":"863257063350583", "odd spacing":true}';
    const response = await post('/api/resend', { body });
    expect(sendPayload.mock.calls[0]![0]).toBe(body);
    expect(response.json<SendResponse>()).toEqual({ result: ACCEPTED, body });
  });

  it('answers 400 and sends nothing without a body', async () => {
    const { sendPayload } = await start();
    const response = await post('/api/resend', { body: '  ' });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'Nothing to resend' });
    expect(sendPayload).not.toHaveBeenCalled();
  });
});

describe('inspection relay', () => {
  it('relays a job, a reading, the latest readings and the quarantine', async () => {
    const { inspect } = await start();
    expect((await get(`/api/jobs/${JOB_ID}`)).json()).toEqual(STORED.ok && STORED.data);
    expect(inspect.getJob).toHaveBeenCalledWith(JOB_ID);
    expect((await get(`/api/readings/${READING_UUID}`)).json()).toEqual(READING);
    expect((await get('/api/readings')).json()).toEqual({ readings: [READING] });
    expect(inspect.listReadings).toHaveBeenCalledWith(10);
    expect((await get('/api/quarantine')).json()).toEqual({ quarantined: [] });
    expect(inspect.listQuarantine).toHaveBeenCalledWith(10);
    const uuid = '019b4f2e-0000-7000-8000-000000000000';
    expect((await get(`/api/quarantine/${uuid}`)).statusCode).toBe(404);
    expect(inspect.getQuarantined).toHaveBeenCalledWith(uuid);
  });

  it.each<[string, number]>([
    ['invalid job id', 400],
    ['404 not_found', 404],
    ['401 unauthorized', 502],
    ['timeout after 5000 ms', 502],
  ])('maps the failure %j to %i', async (detail, status) => {
    await start(ACCEPTED, stubInspect({ getJob: vi.fn(async () => ({ ok: false as const, detail })) }));
    const response = await get('/api/jobs/whatever');
    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({ error: detail });
  });
});

describe('POST /api/samples', () => {
  const samples = loadSamples();
  const expectedStored = new Set(
    samples.filter((sample) => EXPECTATIONS[sample.name]!.result === 'stored').map(sampleBody),
  );
  const apiLike = (body: string): SendResult =>
    expectedStored.has(body)
      ? { outcome: 'accepted', status: 202, jobId: JOB_ID, durationMs: 7 }
      : {
          outcome: 'rejected',
          status: 400,
          detail: 'validation_failed: /Location/Latitude must be <= 90',
          quarantined: true,
          durationMs: 3,
        };
  const sentinelReading = { ...READING, probe_temperature: null, quality_flags: ['probe_temperature_sentinel'] };
  const transformedInspect = (overrides: Partial<InspectClient> = {}) =>
    stubInspect({ getReading: vi.fn(async () => ({ ok: true as const, data: sentinelReading })), ...overrides });

  it('posts all 13 samples byte for byte, in order, and judges each against its expectation', async () => {
    const { sendPayload, inspect } = await start(apiLike, transformedInspect());
    const response = await post('/api/samples');
    expect(response.statusCode).toBe(200);
    expect(sendPayload.mock.calls.map((call) => call[0])).toEqual(samples.map(sampleBody));
    expect(inspect.getJob).toHaveBeenCalledTimes(7);
    const { rows } = response.json<{ rows: SampleRow[] }>();
    expect(rows).toHaveLength(13);
    expect(rows.every((row) => row.verdict.pass)).toBe(true);
    expect(rows.find((row) => row.name === 'Vaccine Shipment Checkpoint')?.expected).toContain(
      'probe 327.67 is a sentinel → probe_temperature null, flag probe_temperature_sentinel',
    );
    expect(rows.filter((row) => row.outcome === 'rejected')).toHaveLength(6);
    expect(inspect.getReading).toHaveBeenCalledTimes(2);
    expect(rows.find((row) => row.name === 'Vaccine Shipment Checkpoint')!.verdict.actual).toBe('stored; transform checked');
    expect(rows.find((row) => row.name === 'Device Name Only')!.verdict.actual).toBe('rejected 400, quarantined');
    expect(response.body).not.toContain(config.API_KEY);
  });

  it('fails a stored sample whose stored reading misses the expected transform', async () => {
    await start(apiLike, stubInspect({ getReading: vi.fn(async () => ({ ok: true as const, data: { ...READING, probe_temperature: 9.9, quality_flags: [] } })) }));
    const { rows } = (await post('/api/samples')).json<{ rows: SampleRow[] }>();
    expect(rows.find((row) => row.name === 'Vaccine Shipment Checkpoint')!.verdict).toEqual({
      pass: false,
      result: 'fail',
      actual: 'stored; probe_temperature 9.9, not null, flag probe_temperature_sentinel missing',
    });
  });

  it('fails a rejected sample the API says it did not quarantine', async () => {
    await start((body) => ({ ...apiLike(body), ...(expectedStored.has(body) ? {} : { quarantined: false }) }), transformedInspect());
    const { rows } = (await post('/api/samples')).json<{ rows: SampleRow[] }>();
    expect(rows.find((row) => row.name === 'Device Name Only')!.verdict).toEqual({
      pass: false,
      result: 'fail',
      actual: 'rejected 400; not quarantined',
    });
  });

  it('marks a sample not verified when the evidence its expectation needs is missing', async () => {
    await start(
      (body) => {
        const result = apiLike(body);
        return expectedStored.has(body) ? result : { ...result, quarantined: undefined };
      },
      stubInspect({ getReading: vi.fn(async () => ({ ok: false as const, detail: 'timeout after 5000 ms' })) }),
    );
    const { rows } = (await post('/api/samples')).json<{ rows: SampleRow[] }>();
    expect(rows.find((row) => row.name === 'Vaccine Shipment Checkpoint')!.verdict).toEqual({
      pass: false,
      result: 'not_verified',
      actual: "stored; stored reading couldn't be fetched",
    });
    expect(rows.find((row) => row.name === 'Device Name Only')!.verdict).toEqual({
      pass: false,
      result: 'not_verified',
      actual: 'rejected 400; quarantine not confirmed',
    });
    expect(rows.find((row) => row.name === 'GPS Location Shipment')!.verdict.result).toBe('pass');
  });

  it('passes samples already stored and fails a stored sample the API rejects', async () => {
    const first = sampleBody(samples[0]!);
    await start(
      (body) => (body === first ? { outcome: 'rejected', status: 400, detail: 'validation_failed', durationMs: 1 } : apiLike(body)),
      transformedInspect({ getJob: vi.fn(async () => job('completed', { outcome: 'duplicate', reading_uuid: READING_UUID })) }),
    );
    const { rows } = (await post('/api/samples')).json<{ rows: SampleRow[] }>();
    expect(rows.filter((row) => row.verdict.pass)).toHaveLength(12);
    expect(rows[0]!.verdict).toEqual({ pass: false, result: 'fail', actual: 'rejected 400' });
    expect(rows.filter((row) => row.outcome === 'duplicate')).toHaveLength(6);
  });

  it('fails a conflict and a rate limit', async () => {
    let count = 0;
    await start(
      (body) => (++count === 1 ? { outcome: 'rate_limited', status: 429, detail: 'Retry-After: 9', durationMs: 1 } : apiLike(body)),
      stubInspect({ getJob: vi.fn(async () => job('completed', { outcome: 'conflict', reading_uuid: READING_UUID })) }),
    );
    const { rows } = (await post('/api/samples')).json<{ rows: SampleRow[] }>();
    expect(rows.filter((row) => row.verdict.pass)).toHaveLength(6);
    expect(rows[0]!.outcome).toBe('rate_limited');
    expect(rows.find((row) => row.outcome === 'conflict')!.verdict).toEqual({ pass: false, result: 'fail', actual: 'conflict' });
  });

  it('answers 500 and sends nothing when the samples file is missing', async () => {
    const sendPayload = vi.fn(async () => ACCEPTED);
    app = await buildApp(config, {
      sendPayload,
      inspect: stubInspect(),
      clientDir,
      loadSamples: () => {
        throw new Error('ENOENT: no such file');
      },
    });
    const response = await post('/api/samples');
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'ENOENT: no such file' });
    expect(sendPayload).not.toHaveBeenCalled();
  });
});

describe('POST /api/trip', () => {
  const trip = (overrides: Record<string, string> = {}) => post('/api/trip', { ...TRIP_DEFAULTS, tripSeed: '42', ...overrides });

  it('sends N generated readings in order and answers with each one, the counts and the shipment', async () => {
    const { sendPayload, inspect } = await start();
    const response = await trip({ tripReadings: '5', tripExcursion: 'on' });
    expect(response.statusCode).toBe(200);
    expect(sendPayload).toHaveBeenCalledTimes(5);
    const payloads = sendPayload.mock.calls.map((call) => JSON.parse(call[0]));
    expect(payloads.map((payload) => payload.EntryTimeEpoch)).toEqual([4, 3, 2, 1, 0].map((step) => NOW - step * 15 * 60_000));
    expect(payloads.every((payload) => payload.DeviceId === '864475040512345' && payload.ShipmentId === 'TRIP-42')).toBe(true);
    expect(inspect.listShipmentReadings).toHaveBeenCalledWith('TRIP-42', 50, expect.any(AbortSignal));
    const body = response.json<TripResponse>();
    expect(body).toMatchObject({ seed: 42, shipmentId: 'TRIP-42', shipment: { count: 1 } });
    expect(body.counts).toMatchObject({ stored: 5, duplicate: 0, rejected: 0 });
    expect(body.items.map((item) => item.timestampMs)).toEqual(payloads.map((payload) => payload.EntryTimeEpoch));
    expect(body.items.some((item) => item.celsius > 8)).toBe(true);
    expect(body.items[0]).toMatchObject({ outcome: 'stored', latitude: payloads[0].Location.Latitude });
  });

  it('is the same trip for the same seed', async () => {
    const { sendPayload } = await start();
    await trip();
    await trip();
    expect(sendPayload.mock.calls.slice(0, 10).map((call) => call[0])).toEqual(sendPayload.mock.calls.slice(10).map((call) => call[0]));
  });

  it('answers 400 with every problem and sends nothing for an invalid trip', async () => {
    const { sendPayload } = await start();
    const response = await trip({ tripReadings: '500', tripStartLatitude: 'north' });
    expect(response.statusCode).toBe(400);
    expect(response.json<{ errors: string[] }>().errors).toEqual(
      expect.arrayContaining(['Readings must be a whole number from 1 to 50', 'Start latitude must be a number from -90 to 90']),
    );
    expect(sendPayload).not.toHaveBeenCalled();
  });

  it('skips the shipment lookup when nothing is stored', async () => {
    const { inspect } = await start({ outcome: 'rejected', status: 400, detail: 'validation_failed', durationMs: 1 });
    const body = (await trip({ tripReadings: '3' })).json<TripResponse>();
    expect(body.counts).toMatchObject({ stored: 0, rejected: 3 });
    expect(body.shipment).toBeNull();
    expect(inspect.listShipmentReadings).not.toHaveBeenCalled();
  });
});

describe('POST /api/burst', () => {
  it('sends N distinct readings without following jobs and summarizes the answers', async () => {
    let count = 0;
    const { sendPayload, inspect } = await start(() =>
      ++count % 4 === 0
        ? { outcome: 'rate_limited', status: 429, detail: 'Retry-After: 3', durationMs: 2 }
        : { outcome: 'accepted', status: 202, jobId: `job-${count}`, durationMs: 10 },
    );
    const response = await post('/api/burst', { count: '20' });
    expect(response.statusCode).toBe(200);
    expect(sendPayload).toHaveBeenCalledTimes(20);
    const bodies = sendPayload.mock.calls.map((call) => call[0]);
    expect(new Set(bodies).size).toBe(20);
    expect(inspect.getJob).not.toHaveBeenCalled();
    expect(response.json()).toMatchObject({
      summary: { requested: 20, attempted: 20, skipped: 0, accepted: 15, rateLimited: 5, other: 0, minMs: 2, medianMs: 10, maxMs: 10 },
      otherDetail: null,
      skippedDetail: null,
      lastJobId: 'job-19',
    });
  });

  it.each<unknown>(['0', '201', 'many', '2.5', '', 3.5, null])('refuses a count of %j', async (count) => {
    const { sendPayload } = await start();
    const response = await post('/api/burst', { count });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'Count must be a whole number from 1 to 200' });
    expect(sendPayload).not.toHaveBeenCalled();
  });

  it('reports the first answer that is neither 202 nor 429', async () => {
    await start({ outcome: 'rejected', status: 401, detail: 'unauthorized', durationMs: 1 });
    const response = await post('/api/burst', { count: 3 });
    expect(response.json()).toMatchObject({ summary: { other: 3 }, otherDetail: 'unauthorized' });
  });
});

describe('POST /api/quarantine/:uuid/replay', () => {
  it('replays server-side and answers with the result without following the job', async () => {
    const inspect = stubInspect();
    await start(ACCEPTED, inspect);
    const response = await post(`/api/quarantine/${QUARANTINE_UUID}/replay`);
    expect(response.statusCode).toBe(200);
    expect(inspect.replayQuarantined).toHaveBeenCalledWith(QUARANTINE_UUID);
    expect(inspect.getJob).not.toHaveBeenCalled();
    expect(response.json()).toEqual({ result: ACCEPTED });
  });

  it('answers a refused replay as its result', async () => {
    const refused: SendResult = { outcome: 'rejected', status: 409, detail: 'not_replayable', durationMs: 3 };
    await start(ACCEPTED, stubInspect({ replayQuarantined: vi.fn(async () => refused) }));
    expect((await post('/api/quarantine/whatever/replay')).json()).toEqual({ result: refused });
  });
});

describe('PAXAFE JSON download', () => {
  const url = `/readings/${READING_UUID}/paxafe.json`;

  it('serves both documents inline, without the Tive body', async () => {
    const payloads = { ...READING.payloads!, tive_payload: { DeviceId: 'x' } };
    await start(ACCEPTED, stubInspect({ getReading: vi.fn(async () => ({ ok: true as const, data: { ...READING, payloads } })) }));
    const response = await get(url);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(response.headers['content-disposition']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual(READING.payloads);
  });

  it('serves one document as an attachment', async () => {
    await start();
    for (const doc of ['sensor', 'location'] as const) {
      const response = await get(`${url}?doc=${doc}&download=1`);
      expect(response.headers['content-disposition']).toBe(`attachment; filename="paxafe-${doc}-${READING_UUID}.json"`);
      expect(response.json()).toEqual(READING.payloads![`paxafe_${doc}`]);
    }
    const both = await get(`${url}?download=1`);
    expect(both.headers['content-disposition']).toBe(`attachment; filename="paxafe-${READING_UUID}.json"`);
  });

  it('refuses a bad uuid or doc without calling the API', async () => {
    const inspect = stubInspect();
    await start(ACCEPTED, inspect);
    expect((await get('/readings/nope/paxafe.json')).statusCode).toBe(400);
    expect((await get(`${url}?doc=other`)).statusCode).toBe(400);
    expect(inspect.getReading).not.toHaveBeenCalled();
  });

  it('passes on a missing reading, a reading without JSON, and API failures', async () => {
    await start(ACCEPTED, stubInspect({ getReading: vi.fn(async () => ({ ok: false as const, detail: '404 not_found' })) }));
    expect((await get(url)).statusCode).toBe(404);
    await app!.close();
    await start(ACCEPTED, stubInspect({ getReading: vi.fn(async () => ({ ok: true as const, data: { ...READING, payloads: null } })) }));
    expect((await get(url)).statusCode).toBe(404);
    await app!.close();
    await start(ACCEPTED, stubInspect({ getReading: vi.fn(async () => ({ ok: false as const, detail: '503 service_unavailable' })) }));
    expect((await get(url)).statusCode).toBe(502);
  });
});

it('answers /health without the password', async () => {
  await start();
  const response = await get('/health', {});
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: 'ok' });
});

describe('password', () => {
  const basic = (credentials: string) => ({ authorization: `Basic ${Buffer.from(credentials).toString('base64')}` });

  it.each<[string, Record<string, string>]>([
    ['no credentials', {}],
    ['a wrong password', basic('reviewer:wrong')],
    ['the password as the user name', basic(`${SENDER_PASSWORD}:`)],
    ['no separator', basic(SENDER_PASSWORD)],
    ['a non-Basic scheme', { authorization: `Bearer ${SENDER_PASSWORD}` }],
  ])('asks for it on %s, before anything is served, sent or read', async (_name, headers) => {
    const inspect = stubInspect();
    const { sendPayload } = await start(ACCEPTED, inspect);
    for (const request of [
      { method: 'GET' as const, url: '/' },
      { method: 'GET' as const, url: '/assets/app-abc.js' },
      { method: 'GET' as const, url: '/api/readings' },
      { method: 'POST' as const, url: '/api/burst', payload: { count: 5 } },
    ]) {
      const response = await app!.inject({ ...request, headers });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Basic realm="iot-sender", charset="UTF-8"');
    }
    expect(sendPayload).not.toHaveBeenCalled();
    expect(inspect.listReadings).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, string>]>([
    ['Sec-Fetch-Site: cross-site', { 'sec-fetch-site': 'cross-site' }],
    ['Sec-Fetch-Site: same-site', { 'sec-fetch-site': 'same-site' }],
    ['an Origin from another host', { origin: 'https://evil.example' }],
    ['a malformed Origin', { origin: 'null' }],
  ])('refuses a POST with %s, even with the password', async (_name, headers) => {
    const { sendPayload } = await start();
    const response = await post('/api/burst', { count: 5 }, headers);
    expect(response.statusCode).toBe(403);
    expect(sendPayload).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, string>]>([
    ['Sec-Fetch-Site: same-origin', { 'sec-fetch-site': 'same-origin' }],
    ['an Origin matching the host', { origin: 'http://localhost:3001', host: 'localhost:3001' }],
    ['no browser headers', {}],
  ])('accepts a POST with %s', async (_name, headers) => {
    await start();
    expect((await post('/api/burst', { count: 1 }, headers)).statusCode).toBe(200);
  });

  it('accepts any user name with the right password', async () => {
    await start();
    expect((await get('/api/config', basic(`anyone:${SENDER_PASSWORD}`))).statusCode).toBe(200);
  });
});
