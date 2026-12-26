import { useCallback, useEffect, useRef, useState } from 'react';
import type { JobStatus, Reading, SendResult } from '../../src/api-types';
import { api, message, noteSendResult } from './api';

export const POLL_INTERVAL_MS = 300;
/** The worker usually finishes in well under a second; past this the job is shown as still queued. */
export const POLL_LIMIT_MS = 10_000;

export type JobPhase =
  | { kind: 'polling'; status?: JobStatus }
  | { kind: 'done'; status: JobStatus }
  | { kind: 'timeout'; status?: JobStatus }
  | { kind: 'unavailable'; detail: string };

export interface FollowDeps {
  getJob: (jobId: string, signal: AbortSignal) => Promise<JobStatus>;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  now: () => number;
  signal: AbortSignal;
  onUpdate: (phase: JobPhase) => void;
}

/** Polls a job until it finishes, a lookup fails or the limit passes. Rejects with the abort reason once aborted. */
export async function followJob(jobId: string, deps: FollowDeps): Promise<JobPhase> {
  const until = deps.now() + POLL_LIMIT_MS;
  let status: JobStatus | undefined;
  for (;;) {
    try {
      status = await deps.getJob(jobId, deps.signal);
    } catch (err) {
      deps.signal.throwIfAborted();
      return { kind: 'unavailable', detail: message(err) };
    }
    deps.signal.throwIfAborted();
    if (status.state === 'completed' || status.state === 'failed') return { kind: 'done', status };
    deps.onUpdate({ kind: 'polling', status });
    if (deps.now() >= until) return { kind: 'timeout', status };
    await deps.sleep(POLL_INTERVAL_MS, deps.signal);
  }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/** Follows a job until it settles or the poll limit passes, for one more reload after a run. */
export async function waitUntilSettled(jobId: string, signal: AbortSignal): Promise<void> {
  await followJob(jobId, { getJob: api.job, sleep: abortableSleep, now: Date.now, signal, onUpdate: () => {} });
}

export interface Tracked {
  result: SendResult;
  /** The JSON text sent, when this page built or resent it. */
  body?: string;
  phase?: JobPhase;
  /** The job ID was already completed by an earlier send from this page. */
  repeat?: boolean;
  reading?: { ok: true; data: Reading } | { ok: false; detail: string };
}

/**
 * Runs a send and follows its job live. Starting another send, or unmounting, aborts the polling of the previous one.
 * `seen` holds job IDs whose jobs completed earlier, so a repeat is reported as the same job instead of a new write.
 */
export function useTrackedSend(onSettled?: (tracked: Tracked) => void) {
  const [tracked, setTracked] = useState<Tracked | null>(null);
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const settled = useRef(onSettled);
  useEffect(() => {
    settled.current = onSettled;
  }, [onSettled]);
  useEffect(() => () => controller.current?.abort(), []);

  const run = useCallback(async (start: () => Promise<Pick<Tracked, 'result' | 'body'>>, seen: readonly string[] = []) => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const { signal } = current;
    setBusy(true);
    try {
      const sent = await start();
      signal.throwIfAborted();
      noteSendResult(sent.result);
      let state: Tracked = sent;
      const jobId = sent.result.outcome === 'accepted' ? sent.result.jobId : undefined;
      if (jobId) {
        state = { ...sent, phase: { kind: 'polling' } };
        setTracked(state);
        const phase = await followJob(jobId, {
          getJob: api.job,
          sleep: abortableSleep,
          now: Date.now,
          signal,
          onUpdate: (update) => setTracked({ ...sent, phase: update }),
        });
        state = { ...sent, phase };
        if (phase.kind === 'done' && phase.status.state === 'completed') {
          if (seen.includes(jobId)) state.repeat = true;
          else if (phase.status.outcome === 'stored' && phase.status.reading_uuid) {
            try {
              state.reading = { ok: true, data: await api.reading(phase.status.reading_uuid, signal) };
            } catch (err) {
              signal.throwIfAborted();
              state.reading = { ok: false, detail: message(err) };
            }
          }
        }
      }
      setTracked(state);
      settled.current?.(state);
    } catch (err) {
      if (signal.aborted) return;
      setTracked({ result: { outcome: 'failed', detail: message(err), durationMs: 0 } });
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }, []);

  return { tracked, busy, run, clear: () => setTracked(null) };
}
