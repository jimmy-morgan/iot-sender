import type { Config } from './config.js';
import { apiUrl } from './send.js';

export interface ApiStatus {
  ready: boolean;
  detail: string;
}

// Short on purpose: a sleeping Render service takes about a minute to wake, and the page asks again until it does.
export const STATUS_TIMEOUT_MS = 5000;

/** Asks the API's /ready, which also starts a sleeping free-tier service waking; never throws. */
export async function checkApi(config: Pick<Config, 'API_URL'>): Promise<ApiStatus> {
  try {
    const response = await fetch(apiUrl(config.API_URL, 'ready'), {
      redirect: 'error',
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
    });
    if (response.ok) return { ready: true, detail: 'ready' };
    return { ready: false, detail: `${response.status}` };
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    return { ready: false, detail: timedOut ? 'no answer yet' : 'unreachable' };
  }
}
