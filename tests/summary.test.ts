import { describe, expect, it } from 'vitest';
import { formatProgress, renderSummary, type SummaryRow } from '../src/summary.js';

const rows: SummaryRow[] = [
  { name: 'Standard Payload', device: '863257063350583', entryTimeEpoch: '1739215646000', outcome: 'accepted', status: 202, jobId: 'tive-3f9a', durationMs: 84 },
  { name: 'Seconds Epoch', device: '863257063350583', entryTimeEpoch: '1739561246', outcome: 'rejected', status: 400, detail: 'validation_failed', durationMs: 12 },
  { name: 'Burst Payload', device: '863257063350591', entryTimeEpoch: '1739216246000', outcome: 'rate_limited', status: 429, detail: 'Retry-After: 30', durationMs: 4 },
  { name: 'Slow Payload', device: '863257063350591', entryTimeEpoch: '1739216546000', outcome: 'failed', detail: 'timeout after 5000 ms', durationMs: 5001 },
];

describe('renderSummary', () => {
  const summary = renderSummary(rows);

  it('has a row per payload with its name, outcome, status and detail', () => {
    const lines = summary.split('\n');
    expect(lines[0]).toMatch(/\| # \| Name +\| Device +\| EntryTimeEpoch \| Outcome +\| Status \| Detail +\| Duration \(ms\) \|/);
    expect(lines[2]).toMatch(/\| 1 \| Standard Payload \| 863257063350583 \| 1739215646000 +\| accepted +\| 202 +\| tive-3f9a +\| 84 +\|/);
    expect(lines[3]).toContain('| rejected ');
    expect(lines[3]).toContain('| validation_failed ');
    expect(lines[4]).toContain('| Retry-After: 30 ');
    expect(lines[5]).toMatch(/\| failed +\| — +\| timeout after 5000 ms \| 5001 +\|/);
  });

  it('ends with the four totals', () => {
    expect(summary.split('\n').at(-1)).toBe('Succeeded: 1   Rejected: 1   Rate-limited: 1   Failed: 1');
  });
});

describe('formatProgress', () => {
  it('formats each outcome as one line', () => {
    expect(formatProgress(1, 4, rows[0]!)).toBe('[1/4] accepted 202 tive-3f9a (84 ms)');
    expect(formatProgress(3, 4, rows[2]!)).toBe('[3/4] rate_limited 429 Retry-After: 30 (4 ms)');
    expect(formatProgress(4, 4, rows[3]!)).toBe('[4/4] failed timeout after 5000 ms');
  });
});
