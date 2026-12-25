export const SENDER_PASSWORD = 'sender-test-password';

/** The Basic credentials the password gate accepts; the user name is ignored. */
export const AUTH = { authorization: `Basic ${Buffer.from(`reviewer:${SENDER_PASSWORD}`).toString('base64')}` };

interface Injector {
  inject(options: { method: 'GET'; url: string; headers: Record<string, string> }): Promise<{ statusCode: number }>;
}

/** Follows a Post/Redirect/Get answer the way a browser does: a 303 becomes a GET of its Location. */
export async function followRedirect<R extends { statusCode: number; headers: Record<string, unknown> }>(
  app: Injector,
  response: R,
): Promise<R> {
  if (response.statusCode !== 303) return response;
  return (await app.inject({ method: 'GET', url: String(response.headers.location), headers: AUTH })) as unknown as R;
}
