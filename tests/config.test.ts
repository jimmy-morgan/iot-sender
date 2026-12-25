import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

const valid = {
  HOST: '0.0.0.0',
  PORT: '3001',
  API_URL: 'http://localhost:3000', API_KEY: 'secret', SENDER_PASSWORD: 'password', REQUEST_TIMEOUT_MS: '5000',
};

function variablesOf(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return err.variables;
    throw err;
  }
  return [];
}

describe('loadConfig', () => {
  it('parses a valid environment', () => {
    expect(loadConfig(valid)).toEqual({ ...valid, PORT: 3001, REQUEST_TIMEOUT_MS: 5000 });
  });

  it('accepts an optional PUBLIC_API_URL', () => {
    expect(loadConfig({ ...valid, PUBLIC_API_URL: 'https://api.example.com' }).PUBLIC_API_URL).toBe('https://api.example.com');
    expect(variablesOf({ ...valid, PUBLIC_API_URL: 'not a url' })).toEqual(['PUBLIC_API_URL']);
    expect(variablesOf({ ...valid, QUEUE_DASHBOARD_URL: 'not a url' })).toEqual(['QUEUE_DASHBOARD_URL']);
  });

  it.each([
    ['HOST', ''],
    ['HOST', '  '],
    ['PORT', ''],
    ['PORT', 'abc'],
    ['PORT', '0'],
    ['PORT', '70000'],
    ['API_URL', 'ftp://localhost'],
    ['API_URL', 'not a url'],
    ['API_KEY', '  '],
    ['SENDER_PASSWORD', '  '],
    ['SENDER_PASSWORD', undefined],
    ['REQUEST_TIMEOUT_MS', ''],
    ['REQUEST_TIMEOUT_MS', '0'],
    ['REQUEST_TIMEOUT_MS', '5s'],
  ])('rejects %s=%j', (name, value) => {
    expect(variablesOf({ ...valid, [name]: value })).toEqual([name]);
  });

  it('names a missing variable without its value and without reading process.env', () => {
    const before = { ...process.env };
    const error = (() => {
      try {
        loadConfig({ ...valid, API_KEY: undefined, REQUEST_TIMEOUT_MS: 'top-secret' });
      } catch (err) {
        return err as ConfigError;
      }
    })();
    expect(error).toBeInstanceOf(ConfigError);
    expect(error!.variables.sort()).toEqual(['API_KEY', 'REQUEST_TIMEOUT_MS']);
    expect(error!.message).not.toContain('top-secret');
    expect(process.env).toEqual(before);
  });
});
