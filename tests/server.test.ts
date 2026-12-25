import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('server', () => {
  it('exits 1 with the ConfigError message on stderr for an invalid config', async () => {
    vi.stubEnv('HOST', '');
    vi.stubEnv('API_KEY', 'server-test-secret');
    vi.stubEnv('SENDER_PASSWORD', 'server-test-password');
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await import('../src/server.js');

    expect(exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('HOST'));
    expect(String(error.mock.calls[0]?.[0])).not.toContain('server-test-secret');
  });
});
