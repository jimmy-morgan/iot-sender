import { useEffect, useState } from 'react';
import type { PipelineHealth } from '../../src/api-types';
import { api, message } from './api';
import type { Tone } from './format';
import { Button, Chip, Problems, Section } from './parts';
import { TONE_TEXT } from './ui';

const RELOAD_MS = 15_000;

const STATUS: Record<PipelineHealth['status'], { label: string; tone: Tone }> = {
  operational: { label: 'Operational', tone: 'green' },
  degraded: { label: 'Degraded', tone: 'amber' },
  down: { label: 'Down', tone: 'red' },
};

const COMPONENT_WORDS: Record<string, { label: string; tone: Tone }> = {
  accepting: { label: 'Accepting', tone: 'green' },
  not_accepting: { label: 'Not accepting', tone: 'red' },
  connected: { label: 'Connected', tone: 'green' },
  unreachable: { label: 'Unreachable', tone: 'red' },
  running: { label: 'Running', tone: 'green' },
  stale: { label: 'No heartbeat', tone: 'amber' },
  unknown: { label: 'Unknown', tone: 'gray' },
};

const number = (value: number | null | undefined) => (value == null ? '–' : value.toLocaleString('en-US'));
const ms = (value: number | null) => (value === null ? '–' : `${value.toLocaleString('en-US')} ms`);

function Component({ name, state }: { name: string; state: string }) {
  const word = COMPONENT_WORDS[state] ?? { label: state, tone: 'gray' as Tone };
  return (
    <div className="rounded-lg border border-mist bg-frost/60 px-4 py-3">
      <p className="text-sm text-muted">{name}</p>
      <p className={`mt-1 font-medium ${TONE_TEXT[word.tone]}`}>{word.label}</p>
    </div>
  );
}

function Count({ label, value, tone }: { label: string; value: number | null | undefined; tone?: Tone }) {
  return (
    <div>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className={`mt-1 font-mono text-2xl tabular-nums ${value && tone ? TONE_TEXT[tone] : 'text-ink'}`}>
        {number(value)}
      </dd>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="font-mono text-sm tabular-nums text-ink">{value}</dd>
    </div>
  );
}

/** The API's own view of the pipeline: what is up, what has flowed through, and how fast. */
function memory(value: PipelineHealth['valkey_memory']): string {
  if (!value) return '–';
  const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (!value.max_bytes) return `${mb(value.used_bytes)} (no limit set)`;
  return `${mb(value.used_bytes)} of ${mb(value.max_bytes)} (${Math.round((value.used_ratio ?? 0) * 100)}%)`;
}

export function PipelinePanel({ refreshKey }: { refreshKey: number }) {
  const [health, setHealth] = useState<PipelineHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [manual, setManual] = useState(0);

  useEffect(() => {
    let current = true;
    const load = () =>
      api.pipeline().then(
        (data) => {
          if (!current) return;
          setHealth(data);
          setError(null);
          setUpdatedAt(new Date());
        },
        // An old answer would keep showing a green status through the very outage that broke this request.
        (err: unknown) => {
          if (!current) return;
          setHealth(null);
          setError(message(err));
        },
      );
    void load();
    const timer = setInterval(() => void load(), RELOAD_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [refreshKey, manual]);

  const status = health ? STATUS[health.status] : error ? { label: 'Unavailable', tone: 'gray' as Tone } : null;
  const updated = updatedAt ? `Last updated ${updatedAt.toISOString().slice(11, 19)} UTC.` : null;
  const queue = health?.queue;
  return (
    <Section
      id="pipeline"
      title="Pipeline health"
      description="Whether each part of the API is up, what has flowed through it, and how long it takes. Reloads every 15 seconds and after every send."
      actions={
        <div className="flex items-center gap-3">
          {status && <Chip tone={status.tone}>{status.label}</Chip>}
          <Button variant="secondary" size="sm" onClick={() => setManual((key) => key + 1)}>
            Refresh
          </Button>
        </div>
      }
    >
      {error && <Problems problems={[`Pipeline health unavailable: ${error}. ${updated ?? 'No answer yet.'}`]} />}
      {!health && !error && <p className="text-sm text-muted">Loading…</p>}
      {health && (
        <div className="rounded-xl border border-mist bg-white p-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Component name="API" state={health.components.api} />
            <Component name="Valkey" state={health.components.valkey} />
            <Component name="PostgreSQL" state={health.components.postgres} />
            <Component name="Worker" state={health.components.worker} />
          </div>
          <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-5 border-t border-mist pt-5 sm:grid-cols-3 lg:grid-cols-6">
            <Count label="Received" value={health.counts.received} />
            <Count label="Stored" value={health.counts.stored} />
            <Count label="Duplicates" value={health.counts.duplicate} />
            <Count label="Conflicts" value={health.counts.conflict} tone="amber" />
            <Count label="Rejected" value={health.counts.rejected} tone="red" />
            <Count label="Dead letters" value={health.counts.dead_letter} tone="red" />
          </dl>
          <dl className="mt-5 divide-y divide-mist border-t border-mist">
            <Row
              label="Queue depth"
              value={queue ? `${number(queue.waiting + queue.delayed)} pending, ${number(queue.active)} active` : '–'}
            />
            <Row
              label="Failed jobs kept by the queue (the worker records each in the quarantine; it checks every minute)"
              value={queue ? number(queue.failed) : '–'}
            />
            <Row label="Valkey memory (new jobs are refused when it's full)" value={memory(health.valkey_memory)} />
            <Row label="p95 webhook response time (accepted payloads)" value={ms(health.latency_ms.ingest_p95)} />
            <Row label="p95 accepted to stored (new readings)" value={ms(health.latency_ms.end_to_end_p95)} />
            <Row label="Readings in PostgreSQL" value={number(health.stored_total)} />
          </dl>
          <p className="mt-4 text-xs text-muted">
            {updated} Counts and latencies since {health.counted_since ? health.counted_since.replace('T', ' ').slice(0, 19) + ' UTC' : 'the first delivery'}
            , over the last {number(Math.max(health.latency_ms.ingest_samples, health.latency_ms.end_to_end_samples))} samples. They live
            in Valkey, so they start over when it does; the PostgreSQL total doesn't. A byte-identical redelivery is answered
            from its existing job, so it counts as received without being processed again.
          </p>
        </div>
      )}
    </Section>
  );
}
