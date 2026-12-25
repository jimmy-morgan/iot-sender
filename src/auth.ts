import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

/** Left open so the host's health check works without the password. */
export const PUBLIC_PATHS: ReadonlySet<string> = new Set(['/health']);

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/** The password from an HTTP Basic `Authorization` header; the user name is ignored. */
export function basicPassword(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Basic\s+([A-Za-z0-9+/]+={0,2})$/i.exec(header.trim());
  if (!match) return null;
  const decoded = Buffer.from(match[1]!, 'base64').toString('utf8');
  const separator = decoded.indexOf(':');
  return separator === -1 ? null : decoded.slice(separator + 1);
}

// The app holds an API key and can send bursts, so every page and form post sits behind one shared password.
export function createPasswordGate(password: string) {
  const expected = digest(password);
  return async function requirePassword(request: FastifyRequest, reply: FastifyReply) {
    if (PUBLIC_PATHS.has(request.url.split('?')[0]!)) return;
    const supplied = basicPassword(request.headers.authorization);
    // Comparing digests keeps the comparison constant-time whatever the supplied length.
    if (supplied !== null && timingSafeEqual(digest(supplied), expected)) return;
    return reply
      .code(401)
      .header('www-authenticate', 'Basic realm="iot-sender", charset="UTF-8"')
      .type('text/plain; charset=utf-8')
      .send('Password required');
  };
}

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

/** True when a browser says the request came from another site; requests without these headers (curl) pass. */
export function isCrossSite(method: string, headers: Record<string, string | string[] | undefined>): boolean {
  if (SAFE_METHODS.has(method)) return false;
  const fetchSite = headers['sec-fetch-site'];
  if (typeof fetchSite === 'string') return fetchSite !== 'same-origin' && fetchSite !== 'none';
  const origin = headers.origin;
  if (typeof origin !== 'string') return false;
  try {
    return new URL(origin).host !== headers.host;
  } catch {
    return true;
  }
}

// The browser resends Basic credentials on any request to this host, so a form on another site could post
// sends and bursts with the app's key unless cross-site posts are refused.
export async function rejectCrossSite(request: FastifyRequest, reply: FastifyReply) {
  if (isCrossSite(request.method, request.headers)) {
    return reply.code(403).type('text/plain; charset=utf-8').send('Cross-site request refused');
  }
}
