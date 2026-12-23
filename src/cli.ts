#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ConfigError, loadConfig } from './config.js';
import { loadPayloads, PayloadFileError } from './payloads.js';
import { sendPayload } from './send.js';
import { formatProgress, renderSummary, type SummaryRow } from './summary.js';

const DEFAULT_FILE = fileURLToPath(new URL('../data/sample-tive-payloads.json', import.meta.url));

export interface Io {
  argv: string[];
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** Sends every payload in order and returns the exit code: 0 only when all were accepted. */
export async function run({ argv, env, out, err }: Io): Promise<number> {
  try {
    const { values } = parseArgs({ args: argv, options: { file: { type: 'string' } } });
    const config = loadConfig(env);
    const file = values.file ? resolve(values.file) : DEFAULT_FILE;
    const samples = loadPayloads(file);

    out(`Sending ${samples.length} payloads to ${new URL('/api/webhook/tive', config.API_URL)}`);
    const rows: SummaryRow[] = [];
    for (const [index, sample] of samples.entries()) {
      const result = await sendPayload(sample, config);
      out(formatProgress(index + 1, samples.length, result));
      rows.push({
        ...result,
        device: String(sample.payload.DeviceId ?? '—'),
        entryTimeEpoch: String(sample.payload.EntryTimeEpoch ?? '—'),
      });
    }
    out('');
    out(renderSummary(rows));
    return rows.every((row) => row.outcome === 'accepted') ? 0 : 1;
  } catch (error) {
    if (error instanceof ConfigError || error instanceof PayloadFileError || error instanceof TypeError) {
      err(error.message);
      return 1;
    }
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await run({
    argv: process.argv.slice(2),
    env: process.env,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
}
