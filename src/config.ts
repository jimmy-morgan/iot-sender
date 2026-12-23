import { z } from 'zod';

type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  constructor(readonly variables: string[]) {
    super(`Invalid or missing environment variables: ${variables.join(', ')}`);
    this.name = 'ConfigError';
  }
}

const nonBlank = z.string().refine((value) => value.trim() !== '');

const schema = z.object({
  HOST: nonBlank,
  PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(65535)),
  API_URL: z.string().refine((value) => {
    try {
      return ['http:', 'https:'].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }),
  TIVE_API_KEY: nonBlank,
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
