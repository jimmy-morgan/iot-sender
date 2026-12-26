import { readFileSync } from 'node:fs';
import type { Reading } from './inspect.js';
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
  /** Checked against the stored reading, so a pass means the transform did this too, not just that it was stored. */
  reading?: { probeTemperatureNull?: true; flags?: string[] };
}

/** What the API does with each provided sample. */
export const EXPECTATIONS: Readonly<Record<string, Expectation>> = Object.freeze({
  'Standard Temperature Shipment': { result: 'stored', note: 'stored' },
  'Device A571992 Reading': { result: 'rejected_400', note: 'rejected 400 (latitude 95), quarantined' },
  'GPS Location Shipment': { result: 'stored', note: 'stored' },
  'Vaccine Shipment Checkpoint': {
    result: 'stored',
    note: 'stored; probe 327.67 is a sentinel → probe_temperature null, flag probe_temperature_sentinel',
    reading: { probeTemperatureNull: true, flags: ['probe_temperature_sentinel'] },
  },
  'Device Name Only': { result: 'rejected_400', note: 'rejected 400 (no DeviceId), quarantined' },
  'Biologics Replenishment Shipment': { result: 'rejected_400', note: 'rejected 400 (seconds epoch), quarantined' },
  'Cellular Location Only': {
    result: 'stored',
    note: 'stored; probe -32768 is a sentinel → probe_temperature null, flag probe_temperature_sentinel',
    reading: { probeTemperatureNull: true, flags: ['probe_temperature_sentinel'] },
  },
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

export type VerdictResult = 'pass' | 'fail' | 'not_verified';

export interface SampleVerdict {
  /** The short actual result shown in the table. */
  actual: string;
  /** `not_verified`: the outcome looked right, but evidence the expectation needs (the stored reading, the API's
   * word that it quarantined the body) couldn't be had, so it is neither a pass nor a fail. */
  result: VerdictResult;
  pass: boolean;
}

const verdict = (actual: string, result: VerdictResult): SampleVerdict => ({ actual, result, pass: result === 'pass' });

/** The stored reading, when the run fetched it: `null` when the lookup failed. */
export type StoredReading = Reading | null | undefined;

function readingProblems(expected: NonNullable<Expectation['reading']>, reading: Reading): string[] {
  const problems: string[] = [];
  if (expected.probeTemperatureNull && reading.probe_temperature !== null) {
    problems.push(`probe_temperature ${String(reading.probe_temperature)}, not null`);
  }
  for (const flag of expected.flags ?? []) {
    if (!reading.quality_flags?.includes(flag)) problems.push(`flag ${flag} missing`);
  }
  return problems;
}

export function judgeSample(
  expectation: Expectation | undefined,
  item: Pick<RunItem, 'send' | 'job'>,
  reading?: StoredReading,
): SampleVerdict {
  const outcome = itemOutcome(item);
  const actual =
    outcome === 'duplicate'
      ? 'already stored'
      : outcome === 'rejected'
        ? `rejected ${item.send.status ?? ''}`.trim()
        : outcome.replace('_', ' ');
  if (!expectation) return verdict(actual, 'fail');
  if (expectation.result === 'stored') {
    if (outcome !== 'stored' && outcome !== 'duplicate') return verdict(actual, 'fail');
    if (!expectation.reading) return verdict(actual, 'pass');
    if (reading === undefined) return verdict(`${actual}; stored reading not identified`, 'not_verified');
    if (reading === null) return verdict(`${actual}; stored reading couldn't be fetched`, 'not_verified');
    const problems = readingProblems(expectation.reading, reading);
    if (problems.length > 0) return verdict(`${actual}; ${problems.join(', ')}`, 'fail');
    return verdict(`${actual}; transform checked`, 'pass');
  }
  if (outcome !== 'rejected' || item.send.status !== 400) return verdict(actual, 'fail');
  if (item.send.quarantined === false) return verdict(`${actual}; not quarantined`, 'fail');
  if (item.send.quarantined === undefined) return verdict(`${actual}; quarantine not confirmed`, 'not_verified');
  return verdict(`${actual}, quarantined`, 'pass');
}
