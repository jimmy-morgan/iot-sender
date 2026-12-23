import { readFileSync } from 'node:fs';

export interface Sample {
  name: string;
  payload: Record<string, unknown>;
}

export class PayloadFileError extends Error {
  constructor(path: string, reason: string) {
    super(`Cannot load payloads from ${path}: ${reason}`);
    this.name = 'PayloadFileError';
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads `{ payloads: [{ name, payload }] }` and returns each entry's name and inner payload. */
export function loadPayloads(path: string): Sample[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new PayloadFileError(path, err instanceof Error ? err.message : String(err));
  }
  const entries = isObject(parsed) ? parsed.payloads : undefined;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new PayloadFileError(path, 'expected a non-empty "payloads" array');
  }
  return entries.map((entry, index) => {
    if (!isObject(entry) || typeof entry.name !== 'string' || !isObject(entry.payload)) {
      throw new PayloadFileError(path, `entry ${index} needs a string "name" and an object "payload"`);
    }
    return { name: entry.name, payload: entry.payload };
  });
}
