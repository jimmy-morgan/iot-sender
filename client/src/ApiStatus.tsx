import { useEffect, useRef, useState } from 'react';
import { api, onUnavailable } from './api';
import { Chip } from './parts';

const WAKING_RECHECK_MS = 5000;
const GIVE_UP_MS = 120_000;

type Phase = 'checking' | 'ready' | 'waking' | 'down';

/**
 * Whether the webhook would accept a payload now (the API's /ready, which checks Valkey). Asking also starts a
 * sleeping free-tier API waking, so it asks every 5 s until ready, for at most 2 minutes, then stops. A later
 * request that finds the API gone (a network error, a 503 or 504, or a send that failed) starts it asking again,
 * at most once per 5 s, and so does `recheckKey` changing after it gave up. `onReady` runs only when a check had
 * actually found the API not ready, so a recheck that finds it fine reloads nothing and can't feed a loop.
 * Whether stored readings are being written is the pipeline health panel's job.
 */
export function ApiStatus({ onReady, recheckKey }: { onReady: () => void; recheckKey: number }) {
  const [phase, setPhase] = useState<Phase>('checking');
  const phaseRef = useRef<Phase>('checking');
  const restart = useRef<() => void>(() => {});

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wakingSince: number | null = null;
    let lastCheckAt = 0;
    let sawNotReady = false;
    const update = (next: Phase) => {
      phaseRef.current = next;
      setPhase(next);
    };
    const check = async () => {
      lastCheckAt = Date.now();
      const status = await api.status().catch(() => ({ ready: false }));
      if (stopped) return;
      if (status.ready) {
        wakingSince = null;
        update('ready');
        if (sawNotReady) onReady();
        sawNotReady = false;
        return;
      }
      sawNotReady = true;
      wakingSince ??= Date.now();
      if (Date.now() - wakingSince > GIVE_UP_MS) {
        update('down');
        return;
      }
      update('waking');
      timer = setTimeout(() => void check(), WAKING_RECHECK_MS);
    };
    restart.current = () => {
      if (stopped || phaseRef.current === 'waking' || phaseRef.current === 'checking') return;
      if (Date.now() - lastCheckAt < WAKING_RECHECK_MS) return;
      clearTimeout(timer);
      wakingSince = null;
      update('waking');
      void check();
    };
    void check();
    const unsubscribe = onUnavailable(() => restart.current());
    return () => {
      stopped = true;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [onReady]);

  useEffect(() => {
    if (recheckKey > 0 && phaseRef.current === 'down') restart.current();
  }, [recheckKey]);

  if (phase === 'ready') return <Chip tone="green">Ready to receive</Chip>;
  if (phase === 'checking') return <Chip tone="gray">Checking the API…</Chip>;
  if (phase === 'down') {
    return (
      <span className="flex items-center gap-2 text-xs text-muted" role="status">
        <Chip tone="red">API not answering</Chip>
        Stopped checking after 2 minutes. Refresh checks again.
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2 text-xs text-muted" role="status">
      <Chip tone="amber">API waking up</Chip>
      Free services sleep when idle; the first answer can take about a minute.
    </span>
  );
}
