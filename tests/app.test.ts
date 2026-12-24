import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import type { InspectClient, InspectResult, JobStatus, Reading } from '../src/inspect.js';
import { buildTivePayload, FORM_DEFAULTS, getPreset, parseForm, PRESETS } from '../src/mock-tive.js';
import type { SendResult } from '../src/send.js';

const NOW = 1_766_491_200_000;
const JOB_ID = `tive-${'b'.repeat(64)}`;
const DEVICE_UUID = '019b4f2e-0000-7000-8000-0000000002d4';
const READING_UUID = '019b4f2e-0000-7000-8000-000000007c1a';
const config: Config = {
  HOST: '127.0.0.1',
  PORT: 3001,
  API_URL: 'http://api.test',
  TIVE_API_KEY: 'app-test-secret-key',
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
    ...overrides,
  };
}

async function start(result: SendResult = ACCEPTED, inspect = stubInspect()) {
  const sendPayload = vi.fn(async (_body: string, _config: Config) => result);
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

function post(url: string, fields: Record<string, string>) {
  return app!.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams(fields).toString(),
  });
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
    const response = await app!.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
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
    expect(response.body).not.toContain(config.TIVE_API_KEY);
  });

  it('sets the content security policy', async () => {
    await start();
    const response = await app!.inject({ method: 'GET', url: '/' });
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
    expect(response.body).not.toContain(config.TIVE_API_KEY);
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
      const response = await app!.inject({ method: 'GET', url: `/?preset=${name}` });
      expect(response.statusCode).toBe(200);
      for (const [field, value] of Object.entries(preset.values)) {
        expect(response.body).toContain(`name="${field}" value="${value}"`);
      }
      expect(response.body).toContain(`Preset: ${preset.label}. Expects ${preset.expects}. Press Send to try it.`);
      expect(hiddenValue(response.body, 'preset')).toBe(name);
    });

    it.each(['unknown', 'constructor', 'toString', 'a&preset=b'])('shows the default form for preset=%s', async (name) => {
      await start();
      const response = await app!.inject({ method: 'GET', url: `/?preset=${name}` });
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
      const response = await app!.inject({ method: 'GET', url: '/' });
      expect(response.body).toContain('No readings stored yet.');
    });

    it('shows why readings are unavailable', async () => {
      const listReadings = vi.fn(async () => ({ ok: false as const, detail: '503 service_unavailable' }));
      await start(ACCEPTED, stubInspect({ listReadings }));
      const response = await app!.inject({ method: 'GET', url: '/' });
      expect(response.body).toContain('Readings unavailable: 503 service_unavailable');
    });

    it('shows a reading without a fix and missing values', async () => {
      const reading = { ...READING, temperature: null, latitude: null, longitude: null, location: null, payloads: null };
      await start(ACCEPTED, stubInspect({ listReadings: vi.fn(async () => ({ ok: true as const, data: { readings: [reading] } })) }));
      const response = await app!.inject({ method: 'GET', url: '/' });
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

  it('answers /health', async () => {
    await start();
    const response = await app!.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });
});
