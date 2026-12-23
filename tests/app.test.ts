import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import type { Config } from '../src/config.js';
import { buildTivePayload, FORM_DEFAULTS, parseForm } from '../src/mock-tive.js';
import type { SendResult } from '../src/send.js';

const NOW = 1_766_491_200_000;
const config: Config = {
  HOST: '127.0.0.1',
  PORT: 3001,
  API_URL: 'http://api.test',
  TIVE_API_KEY: 'app-test-secret-key',
  REQUEST_TIMEOUT_MS: 5000,
};

let app: Awaited<ReturnType<typeof buildApp>> | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(result: SendResult = { outcome: 'accepted', status: 202, jobId: 'tive-abc', durationMs: 84 }) {
  const sendPayload = vi.fn(async () => result);
  app = await buildApp(config, { sendPayload, now: () => NOW });
  return sendPayload;
}

function submit(overrides: Record<string, string> = {}) {
  return app!.inject({
    method: 'POST',
    url: '/send',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ ...FORM_DEFAULTS, ...overrides }).toString(),
  });
}

describe('sender app', () => {
  it('serves the public form with every default and without the key', async () => {
    await start();
    const response = await app!.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    for (const [field, value] of Object.entries(FORM_DEFAULTS)) {
      expect(response.body).toContain(`name="${field}" value="${value}"`);
    }
    expect(response.body).toContain('http://api.test/api/webhook/tive');
    expect(response.body).not.toContain(config.TIVE_API_KEY);
  });

  it('sets the content security policy', async () => {
    await start();
    const response = await app!.inject({ method: 'GET', url: '/' });
    expect(response.headers['content-security-policy']).toBe(
      "default-src 'none';style-src 'unsafe-inline';form-action 'self';frame-ancestors 'none';base-uri 'none'",
    );
  });

  it('sends the built payload once and renders the accepted result with the sent JSON', async () => {
    const sendPayload = await start();
    const response = await submit();
    const parsed = parseForm(FORM_DEFAULTS);
    if ('errors' in parsed) throw new Error('defaults must parse');
    const expected = buildTivePayload(parsed.values, NOW);

    expect(sendPayload).toHaveBeenCalledOnce();
    expect(sendPayload).toHaveBeenCalledWith(expected, config);
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('accepted · 202 · 84 ms');
    expect(response.body).toContain('Job ID: tive-abc');
    expect(response.body).toContain('&quot;EntryTimeEpoch&quot;: 1766491200000');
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
  ])('renders a %o result with 200', async (result, heading, detail) => {
    await start(result);
    const response = await submit();
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain(heading);
    expect(response.body).toContain(detail);
    expect(response.body).toContain('Payload sent');
  });

  it('returns 400 with the marked fields and sends nothing for a form error', async () => {
    const sendPayload = await start();
    const response = await submit({ latitude: '', temperatureC: 'warm' });
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain('name="latitude" value="" inputmode="decimal" class="invalid"');
    expect(response.body).toContain('Required');
    expect(response.body).toContain('name="temperatureC" value="warm"');
    expect(response.body).toContain('Must be a number');
    expect(response.body).toContain('Not sent: fix the 2 fields marked above.');
    expect(response.body).not.toContain('Payload sent');
    expect(sendPayload).not.toHaveBeenCalled();
  });

  it('escapes a device name and an API detail containing markup', async () => {
    await start({ outcome: 'rejected', status: 400, detail: '<script>alert(1)</script>', durationMs: 1 });
    const response = await submit({ deviceName: '<script>name</script>' });
    expect(response.body).not.toContain('<script>');
    expect(response.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(response.body).toContain('value="&lt;script&gt;name&lt;/script&gt;"');
  });

  it('answers /health', async () => {
    await start();
    const response = await app!.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });
});
