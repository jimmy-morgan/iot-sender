import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadPayloads, PayloadFileError } from '../src/payloads.js';
import { makeTempDir, removeTempDirs } from './temp-dirs.js';

function file(content: string): string {
  const path = join(makeTempDir(), 'payloads.json');
  writeFileSync(path, content);
  return path;
}

// The it.each table below creates files at collection time, so cleanup runs once after the whole file.
afterAll(removeTempDirs);

describe('loadPayloads', () => {
  it('returns each entry name and inner payload', () => {
    const path = file(
      JSON.stringify({
        description: 'samples',
        payloads: [{ name: 'First', description: 'd', payload: { DeviceId: '1' } }],
      }),
    );
    expect(loadPayloads(path)).toEqual([{ name: 'First', payload: { DeviceId: '1' } }]);
  });

  it('reads the bundled sample file', () => {
    const samples = loadPayloads(new URL('../data/sample-tive-payloads.json', import.meta.url).pathname);
    expect(samples[0]).toMatchObject({ name: 'Standard Temperature Shipment', payload: { DeviceId: '863257063350583' } });
  });

  it.each([
    ['a missing file', '/nonexistent/payloads.json'],
    ['invalid JSON', file('{not json')],
    ['a bare array', file(JSON.stringify([{ DeviceId: '1' }]))],
    ['an empty payloads array', file(JSON.stringify({ payloads: [] }))],
    ['an entry without a name', file(JSON.stringify({ payloads: [{ payload: {} }] }))],
    ['an entry without a payload object', file(JSON.stringify({ payloads: [{ name: 'x', payload: [] }] }))],
  ])('refuses %s', (_name, path) => {
    expect(() => loadPayloads(path)).toThrow(PayloadFileError);
  });
});
