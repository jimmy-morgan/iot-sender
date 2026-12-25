import { z } from 'zod';

type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  constructor(readonly variables: string[]) {
    super(`Invalid or missing environment variables: ${variables.join(', ')}`);
    this.name = 'ConfigError';
  }
}

const nonBlank = z.string().refine((value) => value.trim() !== '');

const httpUrl = z.string().refine((value) => {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
});

const schema = z.object({
  HOST: nonBlank,
  PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(65535)),
  API_URL: httpUrl,
  // For links the browser follows, when API_URL is a name only this server can resolve (http://api:3000 in compose).
  PUBLIC_API_URL: httpUrl.optional(),
  // The API's Bull Board is off in deployment, so its link is shown only where one is configured.
  QUEUE_DASHBOARD_URL: httpUrl.optional(),
  API_KEY: nonBlank,
  SENDER_PASSWORD: nonBlank,
  REQUEST_TIMEOUT_MS: z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)),
});

export type Config = z.output<typeof schema>;

export function loadConfig(env: Env = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new ConfigError([...new Set(result.error.issues.map((issue) => String(issue.path[0])))]);
  }
  return Object.freeze(result.data);
}
