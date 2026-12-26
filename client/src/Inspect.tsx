import { useEffect, useState } from 'react';
import type { Quarantined, Reading } from '../../src/api-types';
import { api, message } from './api';
import { shown, temperatureTone, utcIso, type Tone } from './format';
import { useTrackedSend } from './job';
import { Button, Chip, JsonTabs, PaxafeLinks, Problems, ResultPanel, Section, Temperature } from './parts';
import { paxafeTabs } from './ui';

type Loaded<T> = { state: 'loading' } | { state: 'ok'; data: T } | { state: 'error'; detail: string };

/** Loads on mount and again whenever `refreshKey` changes; an answer to an older load is ignored. */
function useLoad<T>(load: () => Promise<T>, refreshKey: number): Loaded<T> {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: 'loading' });
  useEffect(() => {
    let current = true;
    load().then(
      (data) => current && setLoaded({ state: 'ok', data }),
      (err: unknown) => current && setLoaded({ state: 'error', detail: message(err) }),
    );
    return () => {
      current = false;
    };
    // `load` is a module-level API call; only the refresh key decides when to load again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);
  return loaded;
}

function Status<T>({ loaded, what, empty }: { loaded: Loaded<T>; what: string; empty: boolean }) {
  if (loaded.state === 'loading') return <p className="text-sm text-muted">Loading…</p>;
  if (loaded.state === 'error') return <Problems problems={[`${what} unavailable: ${loaded.detail}`]} />;
  return empty ? <p className="rounded-lg border border-dashed border-mist p-6 text-center text-sm text-muted">{`No ${what.toLowerCase()} yet.`}</p> : null;
}

const STAGE_TONES: Record<Quarantined['stage'], Tone> = {
  validation: 'red',
  transform: 'gray',
  conflict: 'amber',
  dead_letter: 'red',
};

/** The body is fetched when the row is first opened: the list leaves bodies out, since one can be up to 1 MB. */
function QuarantineBody({ uuid }: { uuid: string }) {
  const [body, setBody] = useState<{ ok: true; value: unknown } | { ok: false; error: string } | null>(null);
  useEffect(() => {
    let current = true;
    api.quarantined(uuid).then(
      (entry) => current && setBody({ ok: true, value: entry.body }),
      (err: unknown) => current && setBody({ ok: false, error: message(err) }),
    );
    return () => {
      current = false;
    };
  }, [uuid]);
  if (body === null) return <p className="text-xs text-muted">Loading the stored body…</p>;
  if (!body.ok) return <Problems problems={[`Couldn't load the stored body: ${body.error}`]} />;
  return (
    <pre className="max-h-80 overflow-auto rounded-md border border-mist bg-frost p-3 font-mono text-xs">
      {JSON.stringify(body.value, null, 2)}
    </pre>
  );
}

function QuarantineRow({ item, onReplay, busy }: { item: Quarantined; onReplay: (uuid: string) => void; busy: boolean }) {
  const [opened, setOpened] = useState(false);
  return (
    <details
      className="group border-b border-mist/70 last:border-b-0"
      onToggle={(event) => event.currentTarget.open && setOpened(true)}
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm hover:bg-frost">
        <Chip tone={STAGE_TONES[item.stage]}>{item.stage}</Chip>
        <span className="min-w-0 flex-1 break-words">{item.reason}</span>
        <span className="tabular-nums text-muted">{item.device_imei ?? 'no IMEI'}</span>
        <span className="text-muted">received {item.receive_count}×</span>
        {item.replayed_at && <Chip tone="blue">replayed</Chip>}
        {item.body_altered && <Chip tone="amber">{item.body_altered}</Chip>}
      </summary>
      <div className="space-y-3 px-3 pb-4">
        <p className="text-xs text-muted">
          Last received {shown(item.last_received_at)}
          {item.replayed_at && `, replayed ${item.replayed_at}${item.replay_job_id ? ` as ${item.replay_job_id}` : ''}`}.
        </p>
        {item.stage === 'conflict' ? (
          <p className="text-xs text-muted">A conflict is kept for review and can't be replayed.</p>
        ) : item.body_altered ? (
          <p className="text-xs text-muted">
            The body was {item.body_altered} to be stored, so it isn't what was sent and can't be replayed.
          </p>
        ) : (
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => onReplay(item.uuid)}>
            Replay
          </Button>
        )}
        {opened && <QuarantineBody uuid={item.uuid} />}
      </div>
    </details>
  );
}

function RefreshButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="secondary" size="sm" onClick={onClick}>
      Refresh
    </Button>
  );
}

export function QuarantinePanel({ refreshKey, onChanged }: { refreshKey: number; onChanged: () => void }) {
  const loaded = useLoad(api.quarantine, refreshKey);
  const [replayed, setReplayed] = useState<string | null>(null);
  const { tracked, busy, run } = useTrackedSend(onChanged);
  const replay = (uuid: string) => {
    setReplayed(uuid);
    void run(() => api.replay(uuid));
  };
  const items = loaded.state === 'ok' ? loaded.data.quarantined : [];
  return (
    <Section
      id="quarantine"
      title="Quarantine"
      description="Payloads the API refused, couldn't transform, or found conflicting with a stored reading, newest first. Replay sends a stored payload through the pipeline again."
      actions={<RefreshButton onClick={onChanged} />}
    >
      {tracked && replayed && (
        <div className="mb-5">
          <p className="mb-2 text-sm text-muted">
            Replay of <code>{replayed}</code>
          </p>
          <ResultPanel tracked={tracked} />
          {tracked.reading?.ok && tracked.reading.data.payloads && (
            <>
              <JsonTabs tabs={paxafeTabs(tracked.reading.data.payloads)} />
              <PaxafeLinks uuid={tracked.reading.data.uuid} />
            </>
          )}
        </div>
      )}
      <Status loaded={loaded} what="Quarantined payloads" empty={items.length === 0} />
      {items.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-mist bg-white">
          {items.map((item) => (
            <QuarantineRow key={item.uuid} item={item} onReplay={replay} busy={busy} />
          ))}
        </div>
      )}
    </Section>
  );
}

function ReadingRow({ reading }: { reading: Reading }) {
  const position = reading.location ? `${shown(reading.latitude)}, ${shown(reading.longitude)}` : 'no fix';
  return (
    <details className="border-b border-mist/70 last:border-b-0">
      <summary className="grid cursor-pointer list-none grid-cols-2 gap-x-4 gap-y-1 px-3 py-2.5 text-sm hover:bg-frost md:grid-cols-[1.4fr_1.2fr_0.7fr_1.2fr_1.5fr]">
        <span className="min-w-0">
          <span className="font-medium">{reading.device.name}</span>{' '}
          <span className="tabular-nums text-muted">{reading.device.imei}</span>
        </span>
        <span className="tabular-nums text-muted">{utcIso(reading.timestamp)}</span>
        <Temperature celsius={reading.temperature} tone={temperatureTone(reading.temperature)} />
        <span className="tabular-nums text-muted">{position}</span>
        <span className="flex flex-wrap gap-1">
          {reading.probe_temperature !== undefined && reading.probe_temperature !== null && (
            <Chip tone="blue">probe {reading.probe_temperature} °C</Chip>
          )}
          {reading.shipment_id && <Chip tone="gray">{reading.shipment_id}</Chip>}
          {reading.quality_flags?.map((flag) => (
            <Chip key={flag} tone="amber">
              {flag}
            </Chip>
          ))}
        </span>
      </summary>
      <div className="px-3 pb-4">
        {reading.payloads ? (
          <>
            <JsonTabs tabs={paxafeTabs(reading.payloads)} />
            <PaxafeLinks uuid={reading.uuid} />
          </>
        ) : (
          <p className="text-xs text-muted">No PAXAFE JSON stored.</p>
        )}
      </div>
    </details>
  );
}

export function ReadingsPanel({ refreshKey, onRefresh }: { refreshKey: number; onRefresh: () => void }) {
  const loaded = useLoad(api.readings, refreshKey);
  const readings = loaded.state === 'ok' ? loaded.data.readings : [];
  return (
    <Section
      id="readings"
      title="Latest stored readings"
      description="The last 10 readings. Temperatures outside 2–8 °C are colored; open a reading for its PAXAFE documents."
      actions={<RefreshButton onClick={onRefresh} />}
    >
      <Status loaded={loaded} what="Stored readings" empty={readings.length === 0} />
      {readings.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-mist bg-white">
          <div className="hidden grid-cols-[1.4fr_1.2fr_0.7fr_1.2fr_1.5fr] gap-x-4 border-b border-mist bg-frost px-3 py-1.5 text-xs font-medium text-muted md:grid">
            <span>Device</span>
            <span>Time (UTC)</span>
            <span>Temperature</span>
            <span>Position</span>
            <span>Probe, shipment, flags</span>
          </div>
          {readings.map((reading) => (
            <ReadingRow key={reading.uuid} reading={reading} />
          ))}
        </div>
      )}
    </Section>
  );
}
