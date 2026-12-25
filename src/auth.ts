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
