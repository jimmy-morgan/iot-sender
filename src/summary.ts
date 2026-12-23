import type { SendResult } from './send.js';

export interface SummaryRow extends SendResult {
  device: string;
  entryTimeEpoch: string;
}

function detailOf(result: SendResult): string {
  return result.jobId ?? result.detail ?? '';
}

export function formatProgress(index: number, total: number, result: SendResult): string {
  const parts = [`[${index}/${total}]`, result.outcome, result.status, detailOf(result)];
  if (result.outcome !== 'failed') parts.push(`(${result.durationMs} ms)`);
  return parts.filter((part) => part !== undefined && part !== '').join(' ');
}

const HEADERS = ['#', 'Name', 'Device', 'EntryTimeEpoch', 'Outcome', 'Status', 'Detail', 'Duration (ms)'];

export function renderSummary(rows: SummaryRow[]): string {
  const cells = rows.map((row, index) => [
    String(index + 1),
    row.name,
    row.device,
    row.entryTimeEpoch,
    row.outcome,
    row.status === undefined ? '—' : String(row.status),
    detailOf(row),
    String(row.durationMs),
  ]);
  const widths = HEADERS.map((header, column) => Math.max(header.length, ...cells.map((line) => line[column]!.length)));
  const format = (line: string[]) => `| ${line.map((cell, column) => cell.padEnd(widths[column]!)).join(' | ')} |`;
  const rule = `|${widths.map((width) => '-'.repeat(width + 2)).join('|')}|`;

  const count = (outcome: SendResult['outcome']) => rows.filter((row) => row.outcome === outcome).length;
  const totals = [
    `Succeeded: ${count('accepted')}`,
    `Rejected: ${count('rejected')}`,
    `Rate-limited: ${count('rate_limited')}`,
    `Failed: ${count('failed')}`,
  ].join('   ');

  return [format(HEADERS), rule, ...cells.map(format), '', totals].join('\n');
}
