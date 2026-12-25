import { readFileSync } from 'node:fs';
import { itemOutcome, type RunItem } from './runs.js';

export interface Sample {
  name: string;
  description: string;
  payload: unknown;
}

export type ExpectedResult = 'stored' | 'rejected_400';

export interface Expectation {
  result: ExpectedResult;
  note: string;
}

/** What the API does with each provided sample. */
export const EXPECTATIONS: Readonly<Record<string, Expectation>> = Object.freeze({
  'Standard Temperature Shipment': { result: 'stored', note: 'stored' },
  'Device A571992 Reading': { result: 'rejected_400', note: 'rejected 400 (latitude 95), quarantined' },
  'GPS Location Shipment': { result: 'stored', note: 'stored' },
  'Vaccine Shipment Checkpoint': {
    result: 'stored',
    note: 'stored; probe 327.67 is a sentinel → probe_temperature null, flag probe_temperature_sentinel',
  },
  'Device Name Only': { result: 'rejected_400', note: 'rejected 400 (no DeviceId), quarantined' },
  'Biologics Replenishment Shipment': { result: 'rejected_400', note: 'rejected 400 (seconds epoch), quarantined' },
  'Cellular Location Only': { result: 'stored', note: 'stored; probe -32768 sentinel flagged' },
  'Standard Temperature Shipment Update': {
    result: 'rejected_400',
    note: 'rejected 400 (numbers sent as strings), quarantined',
  },
  'Device A571992 Follow-up Reading': { result: 'rejected_400', note: 'rejected 400 (longitude -200), quarantined' },
  'Clinical Supply Shipment': { result: 'stored', note: 'stored' },
  'Minimal Data Payload': { result: 'stored', note: 'stored' },
  'Vaccine Shipment Southbound': { result: 'stored', note: 'stored' },
  'Entity and Device Name': { result: 'rejected_400', note: 'rejected 400 (no DeviceId), quarantined' },
});

// Resolves to <repo>/samples from both src/ (tests) and dist/ (the built server and the Docker image).
const SAMPLES_FILE = new URL('../samples/sample-tive-payloads.json', import.meta.url);

export function parseSamples(text: string): Sample[] {
  const parsed = JSON.parse(text) as { payloads?: unknown };
  if (!Array.isArray(parsed.payloads)) throw new Error('sample file has no payloads array');
  return parsed.payloads.map((entry: { name?: unknown; description?: unknown; payload?: unknown }) => {
    if (typeof entry?.name !== 'string' || !('payload' in entry)) throw new Error('sample without name or payload');
    return { name: entry.name, description: String(entry.description ?? ''), payload: entry.payload };
  });
}

let cached: Sample[] | undefined;

export function loadSamples(): Sample[] {
  cached ??= parseSamples(readFileSync(SAMPLES_FILE, 'utf8'));
  return cached;
}

/** Compact JSON of the payload as given in the file, so a re-run is byte-identical and gets the same job ID. */
export function sampleBody(sample: Sample): string {
  return JSON.stringify(sample.payload);
}

export interface SampleVerdict {
  /** The short actual result shown in the table. */
  actual: string;
  pass: boolean;
}

export function judgeSample(expectation: Expectation | undefined, item: Pick<RunItem, 'send' | 'job'>): SampleVerdict {
  const outcome = itemOutcome(item);
  const actual =
    outcome === 'duplicate'
      ? 'already stored'
      : outcome === 'rejected'
        ? `rejected ${item.send.status ?? ''}`.trim()
        : outcome.replace('_', ' ');
  if (!expectation) return { actual, pass: false };
  if (expectation.result === 'stored') return { actual, pass: outcome === 'stored' || outcome === 'duplicate' };
  return { actual, pass: outcome === 'rejected' && item.send.status === 400 };
}
