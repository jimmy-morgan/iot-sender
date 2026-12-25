import { useRef, useState, type FormEvent } from 'react';
import type { AppConfig, FormInput } from '../../src/api-types';
import { api } from './api';
import { prettyJson } from './format';
import { useTrackedSend, type Tracked } from './job';
import { Button, Field, JsonTabs, PaxafeLinks, ResultPanel, Section } from './parts';
import { paxafeTabs, type JsonTab } from './ui';

const FIELDS: { name: keyof FormInput; label: string; numeric?: boolean }[] = [
  { name: 'deviceId', label: 'Device ID (IMEI)' },
  { name: 'deviceName', label: 'Device name' },
  { name: 'temperatureC', label: 'Temperature (°C)', numeric: true },
  { name: 'humidityPct', label: 'Humidity (%)', numeric: true },
  { name: 'batteryPct', label: 'Battery (%)', numeric: true },
  { name: 'timestampMs', label: 'Timestamp (ms)', numeric: true },
  { name: 'latitude', label: 'Latitude', numeric: true },
  { name: 'longitude', label: 'Longitude', numeric: true },
];

const SEEN_JOBS_KEPT = 20;

export function SendPanel({ config, onStored }: { config: AppConfig; onStored: () => void }) {
  const [values, setValues] = useState<FormInput>(config.formDefaults);
  const [preset, setPreset] = useState('');
  const [lastBody, setLastBody] = useState<string | null>(null);
  // Only completed jobs count as seen, so a later "same job" message always means a first write happened.
  const seenJobs = useRef<string[]>([]);
  const { tracked, busy, run } = useTrackedSend((done: Tracked) => {
    if (done.body) setLastBody(done.body);
    const jobId = done.result.jobId;
    const status = done.phase?.kind === 'done' ? done.phase.status : undefined;
    if (jobId && status?.state === 'completed' && (status.outcome === 'stored' || status.outcome === 'duplicate')) {
      seenJobs.current = [...seenJobs.current.filter((id) => id !== jobId), jobId].slice(-SEEN_JOBS_KEPT);
    }
    if (done.result.outcome === 'accepted') onStored();
  });
  const chosen = config.presets.find((item) => item.name === preset);

  const choose = (name: string) => {
    const next = config.presets.find((item) => item.name === name);
    setPreset(next ? name : '');
    setValues(next ? next.values : config.formDefaults);
  };
  const send = (event: FormEvent) => {
    event.preventDefault();
    void run(() => api.send(values, preset), seenJobs.current);
  };
  const resend = () => {
    if (lastBody) void run(() => api.resend(lastBody), seenJobs.current);
  };

  const tabs: JsonTab[] = [];
  if (tracked?.body) tabs.push({ label: 'Payload sent', text: prettyJson(tracked.body) });
  if (tracked?.reading?.ok && tracked.reading.data.payloads) tabs.push(...paxafeTabs(tracked.reading.data.payloads));

  return (
    <Section
      id="send"
      title="Send one reading"
      description="Build a Tive payload from the form, or start from a preset. Blank numbers are sent as null, a blank timestamp uses the time of sending, and nothing is checked here: the API validates."
    >
      <div className="grid gap-6 lg:grid-cols-2">
        <form onSubmit={send} className="rounded-lg border border-mist bg-white p-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Presets">
            {config.presets.map((item) => (
              <button
                key={item.name}
                type="button"
                aria-pressed={item.name === preset}
                onClick={() => choose(item.name)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  item.name === preset
                    ? 'border-cold bg-cold text-white'
                    : 'border-mist bg-white text-ink hover:border-cold/60'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <p className="mt-2 min-h-5 text-xs text-muted">
            {chosen ? (
              <>
                Expects {chosen.expects}.{chosen.note && <> {chosen.note}</>}
              </>
            ) : (
              'Pick a preset to fill the form with a known case.'
            )}
          </p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            {FIELDS.map(({ name, label, numeric }) => (
              <Field
                key={name}
                label={label}
                name={name}
                value={values[name]}
                inputMode={numeric ? 'decimal' : undefined}
                onChange={(event) => setValues({ ...values, [name]: event.target.value })}
              />
            ))}
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={busy}>
              {busy ? 'Sending…' : 'Send'}
            </Button>
            <Button variant="secondary" disabled={busy || !lastBody} onClick={resend}>
              Resend last payload
            </Button>
            <Button variant="quiet" onClick={() => choose('')}>
              Reset to defaults
            </Button>
          </div>
        </form>
        <div className="min-w-0">
          {tracked ? (
            <>
              <ResultPanel tracked={tracked} />
              {tabs.length > 0 && <JsonTabs tabs={tabs} />}
              {tracked.reading?.ok && tracked.reading.data.payloads && <PaxafeLinks uuid={tracked.reading.data.uuid} />}
            </>
          ) : (
            <div className="flex h-full min-h-40 items-center justify-center rounded-lg border border-dashed border-mist p-6 text-center text-sm text-muted">
              Send a reading to follow it from the webhook through the queue to the stored PAXAFE documents.
            </div>
          )}
        </div>
      </div>
    </Section>
  );
}
