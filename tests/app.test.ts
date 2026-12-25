import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTH, followRedirect, SENDER_PASSWORD } from './auth-header.js';
import { buildApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import type { InspectClient, InspectResult, JobStatus, Quarantined, Reading } from '../src/inspect.js';
import { buildTivePayload, FORM_DEFAULTS, getPreset, parseForm, PRESETS } from '../src/mock-tive.js';
import { EXPECTATIONS, loadSamples, sampleBody } from '../src/samples.js';
import type { SendResult } from '../src/send.js';
import { TRIP_DEFAULTS } from '../src/trip.js';

const NOW = 1_766_491_200_000;
const JOB_ID = `tive-${'b'.repeat(64)}`;
const DEVICE_UUID = '019b4f2e-0000-7000-8000-0000000002d4';
const READING_UUID = '019b4f2e-0000-7000-8000-000000007c1a';
const config: Config = {
  HOST: '127.0.0.1',
  PORT: 3001,
  API_URL: 'http://api.test',
  API_KEY: 'app-test-secret-key',
  SENDER_PASSWORD,
  REQUEST_TIMEOUT_MS: 5000,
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

let app: Awaited<ReturnType<typeof buildApp>> | undefined;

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
    replayQuarantined: vi.fn(async (): Promise<SendResult> => ACCEPTED),
    ...overrides,
  };
}

async function start(result: SendResult | ((body: string) => SendResult) = ACCEPTED, inspect = stubInspect()) {
  const sendPayload = vi.fn(async (body: string, _config: Config) =>
    typeof result === 'function' ? result(body) : result,
  );
  let elapsed = 0;
  app = await buildApp(config, {
    sendPayload,
    inspect,
    now: () => NOW + elapsed,
    sleep: async (ms) => {
      elapsed += ms;
    },
  });
  return { sendPayload, inspect };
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

const sentPayload = (sendPayload: Awaited<ReturnType<typeof start>>['sendPayload'], call = 0) =>
  JSON.parse(sendPayload.mock.calls[call]![0]);

function hiddenValue(html: string, name: string): string {
  return /value="([^"]*)"/.exec(html.slice(html.indexOf(`name="${name}"`)))![1]!;
}

describe('sender app', () => {
  it('serves the public form with every default, the presets and the latest readings, without the key', async () => {
    await start();
    const response = await app!.inject({ method: 'GET', url: '/', headers: AUTH });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(response.headers['cache-control']).toBe('no-store');
    for (const [field, value] of Object.entries(FORM_DEFAULTS)) {
      expect(response.body).toContain(`name="${field}" value="${value}"`);
    }
    for (const [name, preset] of Object.entries(PRESETS)) {
      expect(response.body).toContain(`<a href="/?preset=${name}">${preset.label}</a> · expects ${preset.expects}`);
    }
    expect(response.body).toContain('Latest stored readings');
    expect(response.body).toContain('A571992 (863257063350583) · 2025-12-23T12:00:00Z · 5 °C · 40.810562, -73.879285');
    expect(response.body).toContain('http://api.test/api/webhook/tive');
    expect(response.body).not.toContain('Resend last payload');
    expect(response.body).not.toContain(config.API_KEY);
  });

  it('sets the content security policy', async () => {
    await start();
    const response = await app!.inject({ method: 'GET', url: '/', headers: AUTH });
    expect(response.headers['content-security-policy']).toBe(
      "default-src 'none';style-src 'unsafe-inline';form-action 'self';frame-ancestors 'none';base-uri 'none'",
    );
  });

  it('sends the built payload once as compact JSON and shows the stored reading with its PAXAFE JSON', async () => {
    const { sendPayload, inspect } = await start();
    const response = await submit();
    const expected = JSON.stringify(buildTivePayload(parseForm(FORM_DEFAULTS), NOW));

    expect(sendPayload).toHaveBeenCalledOnce();
    expect(sendPayload).toHaveBeenCalledWith(expected, config);
    expect(inspect.getReading).toHaveBeenCalledWith(READING_UUID);
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('accepted · 202 · 84 ms');
    expect(response.body).toContain(`Job ID: ${JOB_ID}`);
    expect(response.body).toContain(`stored · reading ${READING_UUID} · device ${DEVICE_UUID}`);
    expect(response.body).toContain('<summary>PAXAFE sensor</summary><pre>{\n  &quot;device_id&quot;: &quot;A571992&quot;');
    expect(response.body).toContain('<summary>PAXAFE location</summary>');
    expect(response.body).toContain('&quot;EntryTimeEpoch&quot;: 1766491200000');
    expect(response.body).toContain('Resend last payload');
    expect(hiddenValue(response.body, 'lastBody')).toBe(expected.replaceAll('"', '&quot;'));
    expect(response.body).not.toContain(config.API_KEY);
  });

  it.each<[SendResult, string, string]>([
    [
      { outcome: 'rejected', status: 400, detail: 'validation_failed: /Location/Latitude must be <= 90', durationMs: 12 },
      'rejected · 400 · 12 ms',
      'validation_failed: /Location/Latitude must be &lt;= 90',
    ],
    [{ outcome: 'rate_limited', status: 429, detail: 'Retry-After: 30', durationMs: 4 }, 'rate_limited · 429 · 4 ms', 'Retry-After: 30'],
    [{ outcome: 'failed', detail: 'timeout after 5000 ms', durationMs: 5001 }, 'failed · 5001 ms', 'timeout after 5000 ms'],
  ])('renders a %o result with 200 and never polls a job', async (result, heading, detail) => {
    const { inspect } = await start(result);
    const response = await submit();
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain(heading);
    expect(response.body).toContain(detail);
    expect(response.body).toContain('Payload sent');
    expect(response.body).toContain('Resend last payload');
    expect(inspect.getJob).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, string>, Record<string, unknown>]>([
    ['a blank device ID', { deviceId: '' }, { DeviceId: '' }],
    ['latitude abc', { latitude: 'abc' }, { Location: { Latitude: 'abc' } }],
    ['latitude 95', { latitude: '95' }, { Location: { Latitude: 95 } }],
    ['Celsius abc', { temperatureC: 'abc' }, { Temperature: { Celsius: 'abc', Fahrenheit: null } }],
  ])('sends %s unchanged and shows the API answer', async (_name, overrides, expected) => {
    const { sendPayload } = await start({ outcome: 'rejected', status: 400, detail: 'validation_failed', durationMs: 3 });
    const response = await submit(overrides);
    expect(response.statusCode).toBe(200);
    expect(sendPayload).toHaveBeenCalledOnce();
    expect(sentPayload(sendPayload)).toMatchObject(expected);
    expect(response.body).toContain('rejected · 400');
  });

  it('sends the Timestamp field as EntryTimeEpoch', async () => {
    const { sendPayload } = await start();
    await submit({ timestampMs: '1766491200000' });
    expect(sentPayload(sendPayload)).toMatchObject({ EntryTimeEpoch: 1766491200000, EntryTimeUtc: '2025-12-23T12:00:00Z' });
  });

  describe('presets', () => {
    it.each(Object.entries(PRESETS))('fills the form for %s and says what it expects', async (name, preset) => {
      await start();
      const response = await app!.inject({ method: 'GET', url: `/?preset=${name}`, headers: AUTH });
      expect(response.statusCode).toBe(200);
      for (const [field, value] of Object.entries(preset.values)) {
        expect(response.body).toContain(`name="${field}" value="${value}"`);
      }
      expect(response.body).toContain(`Preset: ${preset.label}. Expects ${preset.expects}. Press Send to try it.`);
      expect(hiddenValue(response.body, 'preset')).toBe(name);
    });

    it.each(['unknown', 'constructor', 'toString', 'a&preset=b'])('shows the default form for preset=%s', async (name) => {
      await start();
      const response = await app!.inject({ method: 'GET', url: `/?preset=${name}`, headers: AUTH });
      expect(response.statusCode).toBe(200);
      for (const [field, value] of Object.entries(FORM_DEFAULTS)) {
        expect(response.body).toContain(`name="${field}" value="${value}"`);
      }
      expect(response.body).not.toContain('Preset: ');
      expect(hiddenValue(response.body, 'preset')).toBe('');
    });

    it("applies the preset's payload overrides on Send", async () => {
      const { sendPayload } = await start();
      const preset = getPreset('fractional-accuracy-battery')!;
      await submit({ ...preset.values, preset: 'fractional-accuracy-battery' });
      expect(sentPayload(sendPayload)).toMatchObject({
        Battery: { Percentage: 87.5 },
        Location: { Accuracy: { Meters: 0.4 } },
      });
    });

    it('sends an unknown preset name without overrides', async () => {
      const { sendPayload } = await start();
      const response = await submit({ preset: 'toString' });
      expect(response.statusCode).toBe(200);
      expect(sendPayload.mock.calls[0]![0]).toBe(JSON.stringify(buildTivePayload(parseForm(FORM_DEFAULTS), NOW)));
    });
  });

  describe('job outcome', () => {
    it('remembers a stored job and shows the duplicate message when the same job completes again', async () => {
      const { inspect } = await start();
      const first = await submit();
      expect(hiddenValue(first.body, 'seenJobs')).toBe(JOB_ID);

      const second = await submit({ seenJobs: JOB_ID });
      expect(inspect.getJob).toHaveBeenCalledTimes(2);
      expect(inspect.getReading).toHaveBeenCalledTimes(1);
      expect(second.body).toContain('Duplicate: same job as the previous send, nothing new stored');
      expect(second.body).not.toContain('stored · reading');
    });

    it('shows a worker duplicate and remembers its job', async () => {
      await start(ACCEPTED, stubInspect({ getJob: vi.fn(async () => job('completed', { outcome: 'duplicate' })) }));
      const response = await submit();
      expect(response.body).toContain('duplicate · this reading was already stored, nothing new stored');
      expect(hiddenValue(response.body, 'seenJobs')).toBe(JOB_ID);
    });

    it.each<[string, InspectResult<JobStatus>, string]>([
      ['waiting', job('waiting'), `Still queued after 3 s (waiting). Reload or check GET /api/jobs/${JOB_ID}.`],
      ['failed', job('failed', { outcome: 'failed', failure_reason: 'persist_failed' }), 'Job failed: persist_failed'],
    ])('shows a seen job that is %s in its own state and does not remember it', async (_name, status, line) => {
      const other = `tive-${'c'.repeat(64)}`;
      await start(ACCEPTED, stubInspect({ getJob: vi.fn(async () => status) }));
      const response = await submit({ seenJobs: `${other},${JOB_ID}` });
      expect(response.body).toContain(line);
      expect(response.body).not.toContain('Duplicate: same job');
      expect(hiddenValue(response.body, 'seenJobs')).toBe(`${other},${JOB_ID}`);

      const fresh = await submit({ seenJobs: other });
      expect(hiddenValue(fresh.body, 'seenJobs')).toBe(other);
    });

    it('stops polling after about 3 seconds', async () => {
      const inspect = stubInspect({ getJob: vi.fn(async () => job('active')) });
      await start(ACCEPTED, inspect);
      const response = await submit();
      expect(response.body).toContain('Still queued after 3 s (active)');
      expect(inspect.getJob).toHaveBeenCalledTimes(11);
    });

    it.each(['401 unauthorized', 'rate_limited, Retry-After: 30', 'timeout after 5000 ms'])(
      'still shows the webhook result when the job lookup fails with %s',
      async (detail) => {
        await start(ACCEPTED, stubInspect({ getJob: vi.fn(async () => ({ ok: false as const, detail })) }));
        const response = await submit();
        expect(response.statusCode).toBe(200);
        expect(response.body).toContain('accepted · 202 · 84 ms');
        expect(response.body).toContain(`Result unavailable: ${detail}`);
      },
    );

    it('keeps only well-formed seen job IDs', async () => {
      await start(ACCEPTED, stubInspect({ getJob: vi.fn(async () => job('waiting')) }));
      const response = await submit({ seenJobs: `"><script>,${JOB_ID},nope` });
      expect(hiddenValue(response.body, 'seenJobs')).toBe(JOB_ID);
    });
  });

  describe('resend', () => {
    it('posts the last body byte for byte and shows the duplicate message', async () => {
      const { sendPayload } = await start();
      const first = await submit();
      const lastBody = sendPayload.mock.calls[0]![0];
      const response = await post('/resend', {
        ...FORM_DEFAULTS,
        lastBody,
        seenJobs: hiddenValue(first.body, 'seenJobs'),
      });
      expect(sendPayload).toHaveBeenCalledTimes(2);
      expect(sendPayload.mock.calls[1]![0]).toBe(lastBody);
      expect(response.body).toContain('Duplicate: same job as the previous send, nothing new stored');
    });

    it('answers 400 and sends nothing without a last body', async () => {
      const { sendPayload } = await start();
      const response = await post('/resend', { ...FORM_DEFAULTS, lastBody: '  ' });
      expect(response.statusCode).toBe(400);
      expect(response.body).toContain('Nothing to resend');
      expect(sendPayload).not.toHaveBeenCalled();
    });

    it('sends a last body that is not JSON and renders it raw', async () => {
      const { sendPayload } = await start({ outcome: 'rejected', status: 400, detail: 'validation_failed', durationMs: 2 });
      const response = await post('/resend', { ...FORM_DEFAULTS, lastBody: '{"DeviceId": <oops' });
      expect(response.statusCode).toBe(200);
      expect(sendPayload.mock.calls[0]![0]).toBe('{"DeviceId": <oops');
      expect(response.body).toContain('&quot;DeviceId&quot;: &lt;oops');
    });
  });

  describe('latest stored readings', () => {
    it('shows an empty list', async () => {
      await start(ACCEPTED, stubInspect({ listReadings: vi.fn(async () => ({ ok: true as const, data: { readings: [] } })) }));
      const response = await app!.inject({ method: 'GET', url: '/', headers: AUTH });
      expect(response.body).toContain('No readings stored yet.');
    });

    it('shows why readings are unavailable', async () => {
      const listReadings = vi.fn(async () => ({ ok: false as const, detail: '503 service_unavailable' }));
      await start(ACCEPTED, stubInspect({ listReadings }));
      const response = await app!.inject({ method: 'GET', url: '/', headers: AUTH });
      expect(response.body).toContain('Readings unavailable: 503 service_unavailable');
    });

    it('shows a reading without a fix and missing values', async () => {
      const reading = { ...READING, temperature: null, latitude: null, longitude: null, location: null, payloads: null };
      await start(ACCEPTED, stubInspect({ listReadings: vi.fn(async () => ({ ok: true as const, data: { readings: [reading] } })) }));
      const response = await app!.inject({ method: 'GET', url: '/', headers: AUTH });
      expect(response.body).toContain('A571992 (863257063350583) · 2025-12-23T12:00:00Z · – · no fix');
    });

    it('escapes API values containing markup', async () => {
      const reading = {
        ...READING,
        device: { ...READING.device, name: '<script>alert(1)</script>' },
        payloads: { paxafe_sensor: { device_id: '<script>x</script>' }, paxafe_location: {} },
      };
      const inspect = stubInspect({
        listReadings: vi.fn(async () => ({ ok: true as const, data: { readings: [reading] } })),
        getReading: vi.fn(async () => ({ ok: true as const, data: reading })),
      });
      await start(ACCEPTED, inspect);
      const response = await submit({ deviceName: '<script>name</script>' });
      expect(response.body).not.toContain('<script>');
      expect(response.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(response.body).toContain('value="&lt;script&gt;name&lt;/script&gt;"');
    });
  });

  describe('PAXAFE JSON download', () => {
    const url = `/readings/${READING_UUID}/paxafe.json`;

    it('links to view and download the JSON from a stored reading', async () => {
      await start(ACCEPTED, stubInspect({ listReadings: vi.fn(async () => ({ ok: true as const, data: { readings: [READING] } })) }));
      const response = await app!.inject({ method: 'GET', url: '/', headers: AUTH });
      expect(response.body).toContain(`href="${url}" target="_blank"`);
      expect(response.body).toContain(`href="${url}?download=1" download`);
      expect(response.body).toContain(`href="${url}?doc=sensor&amp;download=1" download`);
      expect(response.body).toContain(`href="${url}?doc=location&amp;download=1" download`);
    });

    it('serves both documents inline, without the Tive body', async () => {
      const payloads = { ...READING.payloads!, tive_payload: { DeviceId: 'x' } };
      await start(ACCEPTED, stubInspect({ getReading: vi.fn(async () => ({ ok: true as const, data: { ...READING, payloads } })) }));
      const response = await app!.inject({ method: 'GET', url, headers: AUTH });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
      expect(response.headers['content-disposition']).toBeUndefined();
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toEqual(READING.payloads);
    });

    it('serves one document as an attachment', async () => {
      await start(ACCEPTED, stubInspect());
      for (const doc of ['sensor', 'location'] as const) {
        const response = await app!.inject({ method: 'GET', url: `${url}?doc=${doc}&download=1`, headers: AUTH });
        expect(response.headers['content-disposition']).toBe(`attachment; filename="paxafe-${doc}-${READING_UUID}.json"`);
        expect(response.json()).toEqual(READING.payloads![`paxafe_${doc}`]);
      }
      const both = await app!.inject({ method: 'GET', url: `${url}?download=1`, headers: AUTH });
      expect(both.headers['content-disposition']).toBe(`attachment; filename="paxafe-${READING_UUID}.json"`);
    });

    it('refuses a bad uuid or doc without calling the API', async () => {
      const inspect = stubInspect();
      await start(ACCEPTED, inspect);
      expect((await app!.inject({ method: 'GET', url: '/readings/nope/paxafe.json', headers: AUTH })).statusCode).toBe(400);
      expect((await app!.inject({ method: 'GET', url: `${url}?doc=other`, headers: AUTH })).statusCode).toBe(400);
      expect(inspect.getReading).not.toHaveBeenCalled();
    });

    it('passes on a missing reading, a reading without JSON, and API failures', async () => {
      await start(ACCEPTED, stubInspect({ getReading: vi.fn(async () => ({ ok: false as const, detail: '404 not_found' })) }));
      expect((await app!.inject({ method: 'GET', url, headers: AUTH })).statusCode).toBe(404);
      await app!.close();
      await start(ACCEPTED, stubInspect({ getReading: vi.fn(async () => ({ ok: true as const, data: { ...READING, payloads: null } })) }));
      expect((await app!.inject({ method: 'GET', url, headers: AUTH })).statusCode).toBe(404);
      await app!.close();
      await start(ACCEPTED, stubInspect({ getReading: vi.fn(async () => ({ ok: false as const, detail: '503 service_unavailable' })) }));
      expect((await app!.inject({ method: 'GET', url, headers: AUTH })).statusCode).toBe(502);
    });

    it('needs the password', async () => {
      await start(ACCEPTED, stubInspect());
      expect((await app!.inject({ method: 'GET', url })).statusCode).toBe(401);
    });
  });

  describe('job outcomes added by the API', () => {
    it('renders a conflict distinctly with the stored reading and does not remember the job', async () => {
      const conflict = job('completed', { outcome: 'conflict', reading_uuid: READING_UUID, device_uuid: DEVICE_UUID });
      const { inspect } = await start(ACCEPTED, stubInspect({ getJob: vi.fn(async () => conflict) }));
      const response = await submit();
      expect(response.body).toContain(
        `Conflict · a different reading for this device and timestamp is already stored; this one was quarantined · stored reading ${READING_UUID}`,
      );
      expect(response.body).toContain('class="result amber"');
      expect(response.body).not.toContain('stored · reading');
      expect(inspect.getReading).not.toHaveBeenCalled();
      expect(hiddenValue(response.body, 'seenJobs')).toBe('');
    });

    it('shows the stored reading of a worker duplicate', async () => {
      const duplicate = job('completed', { outcome: 'duplicate', reading_uuid: READING_UUID });
      await start(ACCEPTED, stubInspect({ getJob: vi.fn(async () => duplicate) }));
      const response = await submit();
      expect(response.body).toContain(
        `duplicate · this reading was already stored, nothing new stored · stored reading ${READING_UUID}`,
      );
    });

    it('shows probe temperature, shipment and quality flags in the latest readings', async () => {
      const reading: Reading = {
        ...READING,
        probe_temperature: null,
        shipment_id: 'INV-45678/VACCINE-BATCH',
        account_id: 478,
        quality_flags: ['probe_temperature_sentinel', 'temperature_from_fahrenheit'],
      };
      const withProbe: Reading = { ...READING, probe_temperature: 4.5, quality_flags: [] };
      await start(
        ACCEPTED,
        stubInspect({ listReadings: vi.fn(async () => ({ ok: true as const, data: { readings: [reading, withProbe] } })) }),
      );
      const response = await app!.inject({ method: 'GET', url: '/', headers: AUTH });
      expect(response.body).toContain(
        '5 °C · 40.810562, -73.879285 · shipment INV-45678/VACCINE-BATCH · flags: probe_temperature_sentinel, temperature_from_fahrenheit',
      );
      expect(response.body).toContain('5 °C · 40.810562, -73.879285 · probe 4.5 °C</summary>');
    });
  });

  describe('send all samples', () => {
    const samples = loadSamples();
    const expectedStored = new Set(
      samples.filter((sample) => EXPECTATIONS[sample.name]!.result === 'stored').map(sampleBody),
    );
    const apiLike = (body: string): SendResult =>
      expectedStored.has(body)
        ? { outcome: 'accepted', status: 202, jobId: JOB_ID, durationMs: 7 }
        : { outcome: 'rejected', status: 400, detail: 'validation_failed: /Location/Latitude must be <= 90', durationMs: 3 };

    it('posts all 13 samples byte for byte, in order, and marks each row against its expectation', async () => {
      const { sendPayload, inspect } = await start(apiLike);
      const response = await post('/samples', {});
      expect(response.statusCode).toBe(200);
      expect(sendPayload.mock.calls.map((call) => call[0])).toEqual(samples.map(sampleBody));
      expect(inspect.getJob).toHaveBeenCalledTimes(7);
      expect(response.body).toContain('13 of 13 as expected.');
      expect(response.body.match(/<td class="pass">pass<\/td>/g)).toHaveLength(13);
      expect(response.body).toContain('<td>Vaccine Shipment Checkpoint</td>');
      expect(response.body).toContain('probe 327.67 is a sentinel → probe_temperature null, flag probe_temperature_sentinel');
      expect(response.body).toContain('<td>400 rejected</td>');
      expect(response.body).not.toContain(config.API_KEY);
    });

    it('passes samples the API reports already stored and fails a stored sample the API rejects', async () => {
      const first = sampleBody(samples[0]!);
      await start(
        (body) => (body === first ? { outcome: 'rejected', status: 400, detail: 'validation_failed', durationMs: 1 } : apiLike(body)),
        stubInspect({ getJob: vi.fn(async () => job('completed', { outcome: 'duplicate', reading_uuid: READING_UUID })) }),
      );
      const response = await post('/samples', {});
      expect(response.body).toContain('12 of 13 as expected.');
      expect(response.body).toContain('<td>already stored</td>');
      expect(response.body).toContain('fail (rejected 400)');
    });

    it('keeps serving the page when the samples file is missing, and sends nothing', async () => {
      const sendPayload = vi.fn(async () => ACCEPTED);
      app = await buildApp(config, {
        sendPayload,
        inspect: stubInspect(),
        loadSamples: () => {
          throw new Error('ENOENT: no such file');
        },
      });
      expect((await app.inject({ method: 'GET', url: '/', headers: AUTH })).body).toContain('Samples unavailable: ENOENT: no such file');
      const response = await post('/samples', {});
      expect(response.statusCode).toBe(500);
      expect(sendPayload).not.toHaveBeenCalled();
    });

    it('shows a conflict and a rate limit as failures', async () => {
      let count = 0;
      await start(
        (body) => (++count === 1 ? { outcome: 'rate_limited', status: 429, detail: 'Retry-After: 9', durationMs: 1 } : apiLike(body)),
        stubInspect({ getJob: vi.fn(async () => job('completed', { outcome: 'conflict', reading_uuid: READING_UUID })) }),
      );
      const response = await post('/samples', {});
      expect(response.body).toContain('6 of 13 as expected.');
      expect(response.body).toContain('Retry-After: 9');
      expect(response.body).toContain('fail (conflict)');
      expect(response.body).toContain('this one was quarantined');
    });
  });

  describe('simulate a trip', () => {
    const trip = (overrides: Record<string, string> = {}) =>
      post('/trip', { ...TRIP_DEFAULTS, tripSeed: '42', ...overrides });

    it('sends N generated readings in order and shows the counts and the shipment', async () => {
      const { sendPayload, inspect } = await start();
      const response = await trip({ tripReadings: '5', tripExcursion: 'on' });
      expect(response.statusCode).toBe(200);
      expect(sendPayload).toHaveBeenCalledTimes(5);
      const payloads = sendPayload.mock.calls.map((call) => JSON.parse(call[0]));
      expect(payloads.map((payload) => payload.EntryTimeEpoch)).toEqual(
        [4, 3, 2, 1, 0].map((step) => NOW - step * 15 * 60_000),
      );
      expect(payloads.every((payload) => payload.DeviceId === '864475040512345' && payload.ShipmentId === 'TRIP-42')).toBe(true);
      expect(inspect.listShipmentReadings).toHaveBeenCalledWith('TRIP-42', 50);
      expect(response.body).toContain('5 sent · stored 5 · already stored 0 · conflict 0 · rejected 0');
      expect(response.body).toContain('GET /api/shipments/TRIP-42/readings: 1 stored readings.');
      expect(response.body).toContain('class="excursion"');
      expect(response.body).toContain('name="tripExcursion" value="on" checked');
      expect(response.body).toContain('name="tripSeed" value="42"');
    });

    it('is the same trip for the same seed', async () => {
      const { sendPayload } = await start();
      await trip();
      await trip();
      expect(sendPayload.mock.calls.slice(0, 10).map((call) => call[0])).toEqual(
        sendPayload.mock.calls.slice(10).map((call) => call[0]),
      );
    });

    it('answers 400 with the problems and sends nothing for an invalid trip', async () => {
      const { sendPayload } = await start();
      const response = await trip({ tripReadings: '500', tripStartLatitude: 'north' });
      expect(response.statusCode).toBe(400);
      expect(response.body).toContain('Readings must be a whole number from 1 to 50');
      expect(response.body).toContain('Start latitude must be a number from -90 to 90');
      expect(response.body).toContain('name="tripReadings" value="500"');
      expect(sendPayload).not.toHaveBeenCalled();
    });

    it('counts rejected and conflicting readings and skips the shipment lookup when nothing is stored', async () => {
      const { inspect } = await start(
        { outcome: 'rejected', status: 400, detail: 'validation_failed', durationMs: 1 },
      );
      const response = await trip({ tripReadings: '3' });
      expect(response.body).toContain('3 sent · stored 0 · already stored 0 · conflict 0 · rejected 3');
      expect(inspect.listShipmentReadings).not.toHaveBeenCalled();
    });
  });

  describe('burst', () => {
    it('sends N distinct readings without following jobs and summarizes the answers', async () => {
      let count = 0;
      const { sendPayload, inspect } = await start(() =>
        ++count % 4 === 0
          ? { outcome: 'rate_limited', status: 429, detail: 'Retry-After: 3', durationMs: 2 }
          : { outcome: 'accepted', status: 202, jobId: JOB_ID, durationMs: 10 },
      );
      const response = await post('/burst', { burstCount: '20' });
      expect(response.statusCode).toBe(200);
      expect(sendPayload).toHaveBeenCalledTimes(20);
      const bodies = sendPayload.mock.calls.map((call) => call[0]);
      expect(new Set(bodies).size).toBe(20);
      expect(new Set(bodies.map((body) => JSON.parse(body).EntryTimeEpoch)).size).toBe(20);
      expect(inspect.getJob).not.toHaveBeenCalled();
      expect(response.body).toContain('202: 15 · 429: 5 · other: 0 · latency min 2 / median 10 / max 10 ms');
      expect(response.body).toContain('name="burstCount" value="20"');
    });

    it.each(['0', '201', 'many', '2.5'])('refuses a count of %j', async (burstCount) => {
      const { sendPayload } = await start();
      const response = await post('/burst', { burstCount });
      expect(response.statusCode).toBe(400);
      expect(response.body).toContain('Count must be a whole number from 1 to 200');
      expect(sendPayload).not.toHaveBeenCalled();
    });

    it('shows the first answer that is neither 202 nor 429', async () => {
      await start({ outcome: 'rejected', status: 401, detail: 'unauthorized', durationMs: 1 });
      const response = await post('/burst', { burstCount: '3' });
      expect(response.body).toContain('other: 3');
      expect(response.body).toContain('First other answer: unauthorized');
    });
  });

  describe('quarantine', () => {
    const QUARANTINE_UUID = '019b4f2e-0000-7000-8000-00000000abcd';
    const item = (fields: Partial<Quarantined> = {}): Quarantined => ({
      uuid: QUARANTINE_UUID,
      stage: 'validation',
      reason: 'validation_failed: /Location/Latitude must be <= 90',
      device_imei: '863257063350583',
      entry_time_epoch: 1739215646000,
      receive_count: 3,
      first_received_at: '2026-12-24T10:00:00.000Z',
      last_received_at: '2026-12-24T11:00:00.000Z',
      replayed_at: null,
      replay_job_id: null,
      body: { DeviceId: '863257063350583', Location: { Latitude: 95 } },
      ...fields,
    });
    const listing = (...items: Quarantined[]) =>
      vi.fn(async () => ({ ok: true as const, data: { quarantined: items } }));

    it('lists the latest 10 quarantined payloads with their body and a Replay button', async () => {
      const inspect = stubInspect({
        listQuarantine: listing(
          item(),
          item({ uuid: '019b4f2e-0000-7000-8000-00000000beef', stage: 'conflict', reason: 'conflicting_reading', device_imei: null }),
        ),
      });
      await start(ACCEPTED, inspect);
      const response = await app!.inject({ method: 'GET', url: '/', headers: AUTH });
      expect(inspect.listQuarantine).toHaveBeenCalledWith(10);
      expect(response.body).toContain(
        'validation · validation_failed: /Location/Latitude must be &lt;= 90 · 863257063350583 · received 3× · last 2026-12-24T11:00:00.000Z',
      );
      expect(response.body).toContain(`action="/quarantine/${QUARANTINE_UUID}/replay"`);
      expect(response.body).toContain('&quot;Latitude&quot;: 95');
      expect(response.body).toContain('conflict · conflicting_reading · no IMEI');
      expect(response.body).toContain('A conflict is kept for review and cannot be replayed.');
      expect(response.body).not.toContain('/quarantine/019b4f2e-0000-7000-8000-00000000beef/replay');
    });

    it('shows an empty or unavailable quarantine', async () => {
      await start(ACCEPTED, stubInspect({ listQuarantine: listing() }));
      expect((await app!.inject({ method: 'GET', url: '/', headers: AUTH })).body).toContain('Nothing quarantined.');
      await app!.close();
      await start(ACCEPTED, stubInspect({ listQuarantine: vi.fn(async () => ({ ok: false as const, detail: '404 not_found' })) }));
      expect((await app!.inject({ method: 'GET', url: '/', headers: AUTH })).body).toContain('Quarantine unavailable: 404 not_found');
    });

    it('marks a replayed item', async () => {
      await start(ACCEPTED, stubInspect({ listQuarantine: listing(item({ replayed_at: '2026-12-24T12:00:00.000Z', replay_job_id: JOB_ID })) }));
      const response = await app!.inject({ method: 'GET', url: '/', headers: AUTH });
      expect(response.body).toContain(`replayed 2026-12-24T12:00:00.000Z (${JOB_ID})`);
    });

    it('replays server-side, follows the job and shows the stored reading', async () => {
      const inspect = stubInspect();
      await start(ACCEPTED, inspect);
      const response = await post(`/quarantine/${QUARANTINE_UUID}/replay`, {});
      expect(response.statusCode).toBe(200);
      expect(inspect.replayQuarantined).toHaveBeenCalledWith(QUARANTINE_UUID);
      expect(inspect.getJob).toHaveBeenCalledWith(JOB_ID);
      expect(response.body).toContain(`Replay of ${QUARANTINE_UUID}:`);
      expect(response.body).toContain('accepted · 202 · 84 ms');
      expect(response.body).toContain(`stored · reading ${READING_UUID}`);
      expect(response.body).not.toContain(config.API_KEY);
    });

    it.each<[SendResult, string]>([
      [{ outcome: 'rejected', status: 400, detail: 'validation_failed: /Location/Latitude must be <= 90', durationMs: 3 }, 'validation_failed: /Location/Latitude must be &lt;= 90'],
      [{ outcome: 'rejected', status: 404, detail: 'not_found', durationMs: 3 }, 'not_found'],
      [{ outcome: 'rejected', status: 409, detail: 'not_replayable', durationMs: 3 }, 'not_replayable'],
      [{ outcome: 'rejected', detail: 'invalid quarantine uuid', durationMs: 0 }, 'invalid quarantine uuid'],
    ])('shows a refused replay (%o) without polling', async (result, detail) => {
      const inspect = stubInspect({ replayQuarantined: vi.fn(async () => result) });
      await start(ACCEPTED, inspect);
      const response = await post('/quarantine/whatever/replay', {});
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('class="result red"');
      expect(response.body).toContain(detail);
      expect(inspect.getJob).not.toHaveBeenCalled();
    });
  });

  describe('Post/Redirect/Get', () => {
    const rawPost = (url: string, payload: string) =>
      app!.inject({ method: 'POST', url, headers: { ...AUTH, 'content-type': 'application/x-www-form-urlencoded' }, payload });

    it.each<[string, string, number]>([
      ['/send', new URLSearchParams(Object.entries(FORM_DEFAULTS).map(([k, v]) => [k, String(v ?? '')])).toString(), 200],
      ['/resend', 'lastBody=%7B%7D', 200],
      ['/resend', 'lastBody=', 400],
      ['/samples', '', 200],
      ['/trip', new URLSearchParams({ ...TRIP_DEFAULTS, tripReadings: '2', tripSeed: '7' }).toString(), 200],
      ['/trip', new URLSearchParams({ ...TRIP_DEFAULTS, tripReadings: '999' }).toString(), 400],
      ['/burst', 'burstCount=3', 200],
      ['/burst', 'burstCount=0', 400],
      [`/quarantine/019b4f2e-0000-7000-8000-0000000000aa/replay`, '', 200],
    ])('answers POST %s (%s) with 303 to a result page that shows status %i', async (url, payload, status) => {
      await start();
      const response = await rawPost(url, payload);
      expect(response.statusCode).toBe(303);
      expect(response.headers.location).toMatch(/^\/\?result=[0-9a-f-]{36}$/);
      const shown = await app!.inject({ method: 'GET', url: String(response.headers.location), headers: AUTH });
      expect(shown.statusCode).toBe(status);
      expect(shown.headers['cache-control']).toBe('no-store');
    });

    it('reloading a result page shows it again without sending anything', async () => {
      const { sendPayload } = await start();
      const response = await rawPost('/samples', '');
      const sends = sendPayload.mock.calls.length;
      expect(sends).toBeGreaterThan(0);
      const first = await app!.inject({ method: 'GET', url: String(response.headers.location), headers: AUTH });
      const second = await app!.inject({ method: 'GET', url: String(response.headers.location), headers: AUTH });
      expect(second.body).toContain('Standard Temperature Shipment');
      expect(second.body).toBe(first.body);
      expect(sendPayload).toHaveBeenCalledTimes(sends);
    });

    it.each(['019b4f2e-0000-7000-8000-000000000000', 'not-an-id'])(
      'says a result is gone for %s and sends nothing',
      async (id) => {
        const { sendPayload } = await start();
        const response = await app!.inject({ method: 'GET', url: `/?result=${id}`, headers: AUTH });
        expect(response.statusCode).toBe(200);
        expect(response.body).toContain('That result is no longer kept; nothing was sent again.');
        expect(sendPayload).not.toHaveBeenCalled();
      },
    );
  });

  it('links the API docs and both READMEs, opening in a new tab', async () => {
    await start();
    const { body } = await app!.inject({ method: 'GET', url: '/', headers: AUTH });
    for (const href of [
      'http://api.test/docs',
      'https://github.com/jimmy-morgan/iot-api#readme',
      'https://github.com/jimmy-morgan/iot-sender#readme',
    ]) {
      expect(body).toContain(`<a href="${href}" target="_blank" rel="noopener noreferrer">`);
    }
  });

  it('links the docs at PUBLIC_API_URL when API_URL is only reachable from the server', async () => {
    app = await buildApp({ ...config, API_URL: 'http://api:3000', PUBLIC_API_URL: 'http://localhost:3000' }, { inspect: stubInspect() });
    const { body } = await app.inject({ method: 'GET', url: '/', headers: AUTH });
    expect(body).toContain('<a href="http://localhost:3000/docs"');
    expect(body).not.toContain('http://api:3000/docs');
  });

  it('links the queue dashboard only when QUEUE_DASHBOARD_URL is set', async () => {
    await start();
    expect((await app!.inject({ method: 'GET', url: '/', headers: AUTH })).body).not.toContain('Queue dashboard');
    await app!.close();
    const dashboard = 'http://localhost:3000/admin/queues/queue/tive-webhooks';
    app = await buildApp({ ...config, QUEUE_DASHBOARD_URL: dashboard }, { inspect: stubInspect() });
    const { body } = await app.inject({ method: 'GET', url: '/', headers: AUTH });
    expect(body).toContain(`<a href="${dashboard}" target="_blank" rel="noopener noreferrer">Queue dashboard</a>`);
  });

  it('answers /health without the password', async () => {
    await start();
    const response = await app!.inject({ method: 'GET', url: '/health' });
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
    ])('asks for it on %s, before anything is sent or read', async (_name, headers) => {
      const inspect = stubInspect();
      const { sendPayload } = await start(ACCEPTED, inspect);
      for (const request of [
        { method: 'GET' as const, url: '/' },
        { method: 'POST' as const, url: '/burst', payload: 'count=5' },
      ]) {
        const response = await app!.inject({
          ...request,
          headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
        });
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
      const response = await app!.inject({
        method: 'POST',
        url: '/burst',
        headers: { ...AUTH, ...headers, 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'count=5',
      });
      expect(response.statusCode).toBe(403);
      expect(sendPayload).not.toHaveBeenCalled();
    });

    it.each<[string, Record<string, string>]>([
      ['Sec-Fetch-Site: same-origin', { 'sec-fetch-site': 'same-origin' }],
      ['an Origin matching the host', { origin: 'http://localhost:3001', host: 'localhost:3001' }],
      ['no browser headers', {}],
    ])('accepts a POST with %s', async (_name, headers) => {
      await start();
      const response = await app!.inject({
        method: 'POST',
        url: '/samples',
        headers: { ...AUTH, ...headers, 'content-type': 'application/x-www-form-urlencoded' },
        payload: '',
      });
      expect(response.statusCode).not.toBe(403);
    });

    it('accepts any user name with the right password', async () => {
      await start();
      const response = await app!.inject({ method: 'GET', url: '/', headers: basic(`anyone:${SENDER_PASSWORD}`) });
      expect(response.statusCode).toBe(200);
    });
  });
});
