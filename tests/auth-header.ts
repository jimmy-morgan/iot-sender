export const SENDER_PASSWORD = 'sender-test-password';

/** The Basic credentials the password gate accepts; the user name is ignored. */
export const AUTH = { authorization: `Basic ${Buffer.from(`reviewer:${SENDER_PASSWORD}`).toString('base64')}` };
