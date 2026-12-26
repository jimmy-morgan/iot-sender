import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { Chip } from './parts';

const WAKING_RECHECK_MS = 5000;
const READY_RECHECK_MS = 30_000;
const GIVE_UP_MS = 120_000;

type Phase = 'checking' | 'ready' | 'waking' | 'down';

/**
 * Whether the webhook would accept a payload now (the API's /ready, which checks Valkey). Asking also starts a
 * sleeping free-tier API waking, so it asks every 5 s until ready, then every 30 s in case it sleeps or restarts.
 * Whether stored readings are being written is the pipeline health panel's job.
 */
export function ApiStatus({ onReady }: { onReady: () => void }) {
  const [phase, setPhase] = useState<Phase>('checking');
  const phaseRef = useRef<Phase>('checking');

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wakingSince: number | null = null;
    const update = (next: Phase) => {
      const previous = phaseRef.current;
      phaseRef.current = next;
      setPhase(next);
      if (next === 'ready' && (previous === 'waking' || previous === 'down')) onReady();
    };
    const check = async () => {
      const status = await api.status().catch(() => ({ ready: false }));
      if (stopped) return;
      if (status.ready) {
        wakingSince = null;
        update('ready');
        timer = setTimeout(() => void check(), READY_RECHECK_MS);
        return;
      }
      wakingSince ??= Date.now();
      update(Date.now() - wakingSince > GIVE_UP_MS ? 'down' : 'waking');
      timer = setTimeout(() => void check(), WAKING_RECHECK_MS);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [onReady]);

  if (phase === 'ready') return <Chip tone="green">Ready to receive</Chip>;
  if (phase === 'checking') return <Chip tone="gray">Checking the API…</Chip>;
  if (phase === 'down') {
    return (
      <span className="flex items-center gap-2 text-xs text-muted" role="status">
        <Chip tone="red">API not answering</Chip>
        Still checking every 5 s.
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
