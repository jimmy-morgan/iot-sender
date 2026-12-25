import type { FollowedItem, ItemOutcome, JobStatus, SendResult } from '../../src/api-types';
import { POLL_LIMIT_MS, type Tracked } from './job';

export const CONFLICT_LINE =
  'Conflict · a different reading for this device and timestamp is already stored; this one was quarantined';

export type Tone = 'green' | 'red' | 'amber' | 'gray' | 'blue';

export function shown(value: unknown): string {
  return value === null || value === undefined ? '–' : String(value);
}

/** Epoch milliseconds as ISO-8601 UTC without milliseconds. */
export function utcIso(ms: unknown): string {
  if (typeof ms !== 'number') return '–';
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? '–' : date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function storedAs(status: JobStatus | undefined): string {
  return status?.reading_uuid ? ` · stored reading ${status.reading_uuid}` : '';
}

/** The badge for a send as it moves from accepted through the job's states to its outcome. */
export function badge(tracked: Tracked): { label: string; tone: Tone } {
  const { result, phase } = tracked;
  if (result.outcome === 'rejected') return { label: `rejected ${shown(result.status)}`, tone: 'red' };
  if (result.outcome === 'rate_limited') return { label: 'rate limited', tone: 'amber' };
  if (result.outcome === 'failed') return { label: 'failed', tone: 'gray' };
  if (!phase) return { label: 'accepted', tone: 'blue' };
  switch (phase.kind) {
    case 'polling':
      return { label: phase.status ? phase.status.state : 'accepted', tone: 'blue' };
    case 'timeout':
      return { label: 'still queued', tone: 'amber' };
    case 'unavailable':
      return { label: 'result unavailable', tone: 'gray' };
    case 'done': {
      const { status } = phase;
      if (status.state === 'failed' || status.outcome === 'failed') return { label: 'job failed', tone: 'red' };
      if (tracked.repeat) return { label: 'same job', tone: 'amber' };
      if (status.outcome === 'conflict') return { label: 'conflict', tone: 'amber' };
      if (status.outcome === 'duplicate') return { label: 'duplicate', tone: 'green' };
      return { label: status.outcome ?? 'completed', tone: 'green' };
    }
  }
}

/** The lines under the badge: the webhook answer, then what the job did. */
export function resultLines(tracked: Tracked): string[] {
  const { result, phase } = tracked;
  const heading = [result.outcome, result.status, `${result.durationMs} ms`].filter((part) => part !== undefined).join(' · ');
  if (result.outcome !== 'accepted') return [heading, result.detail ?? ''];
  const lines = [heading, `Job ID: ${result.jobId}`];
  if (!phase) return lines;
  switch (phase.kind) {
    case 'polling':
      lines.push(`Following the job${phase.status ? ` (${phase.status.state})` : ''}…`);
      break;
    case 'timeout':
      lines.push(`Still ${shown(phase.status?.state)} after ${POLL_LIMIT_MS / 1000} s. Check GET /api/jobs/${result.jobId}.`);
      break;
    case 'unavailable':
      lines.push(`Result unavailable: ${phase.detail}`);
      break;
    case 'done': {
      const { status } = phase;
      if (status.state === 'failed') lines.push(`Job failed: ${shown(status.failure_reason)}`);
      else if (tracked.repeat) lines.push('Duplicate: same job as the previous send, nothing new stored');
      else if (status.outcome === 'duplicate') lines.push(`duplicate · this reading was already stored, nothing new stored${storedAs(status)}`);
      else if (status.outcome === 'conflict') lines.push(`${CONFLICT_LINE}${storedAs(status)}`);
      else if (status.outcome === 'stored') {
        lines.push(`stored · reading ${shown(status.reading_uuid)} · device ${shown(status.device_uuid)}`);
        if (tracked.reading && !tracked.reading.ok) lines.push(`PAXAFE JSON unavailable: ${tracked.reading.detail}`);
      } else lines.push('completed');
    }
  }
  return lines;
}


export function httpCell(send: SendResult): string {
  return send.status === undefined ? send.outcome : `${send.status} ${send.outcome}`;
}

export const JOB_CELLS: Record<ItemOutcome, string> = {
  stored: 'stored',
  duplicate: 'already stored',
  conflict: 'conflict',
  job_failed: 'job failed',
  queued: 'still queued',
  unavailable: 'unavailable',
  rejected: '–',
  rate_limited: '–',
  failed: '–',
};

export function itemDetail(item: FollowedItem): string {
  const status = item.job?.ok ? item.job.data : undefined;
  switch (item.outcome) {
    case 'stored':
      return `reading ${shown(status?.reading_uuid)}`;
    case 'duplicate':
      return `nothing new stored${storedAs(status)}`;
    case 'conflict':
      return `a different reading for this device and timestamp is already stored; this one was quarantined${storedAs(status)}`;
    case 'job_failed':
      return shown(status?.failure_reason);
    case 'queued':
      return `${shown(status?.state)} after 3 s: GET /api/jobs/${item.send.jobId}`;
    case 'unavailable':
      return item.job && !item.job.ok ? `job lookup: ${item.job.detail}` : 'no job status';
    default:
      return item.send.detail ?? '';
  }
}

/** The pharmaceutical cold-chain range; readings outside it are excursions. */
export const COLD_CHAIN_MIN_C = 2;
export const COLD_CHAIN_MAX_C = 8;

export function temperatureTone(celsius: number | null | undefined): Tone | null {
  if (celsius === null || celsius === undefined) return null;
  if (celsius > COLD_CHAIN_MAX_C) return 'red';
  return celsius < COLD_CHAIN_MIN_C ? 'blue' : 'green';
}

export interface Pipeline {
  labels: [string, string, string, string];
  /** The step the send has reached: 0 sent, 1 queued, 2 processing, 3 finished. */
  reached: number;
  tone: Tone;
  /** The job is still being followed. */
  active: boolean;
}

/** Where a send is in the pipeline: the webhook answer, the queue, the worker, and the job's outcome. */
export function pipeline(tracked: Tracked): Pipeline {
  const { result, phase } = tracked;
  const { label, tone } = badge(tracked);
  const labels: Pipeline['labels'] = ['Sent', 'Queued', 'Processing', 'Stored'];
  if (result.outcome !== 'accepted') {
    labels[0] = label.charAt(0).toUpperCase() + label.slice(1);
    return { labels, reached: 0, tone, active: false };
  }
  if (!phase || phase.kind === 'polling') {
    return { labels, reached: phase?.status?.state === 'active' ? 2 : 1, tone: 'blue', active: true };
  }
  if (phase.kind === 'timeout') return { labels, reached: phase.status?.state === 'active' ? 2 : 1, tone, active: false };
  if (phase.kind === 'unavailable') return { labels, reached: 1, tone, active: false };
  labels[3] = label.charAt(0).toUpperCase() + label.slice(1);
  return { labels, reached: 3, tone, active: false };
}
