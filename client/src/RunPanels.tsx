import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  AppConfig,
  BurstResponse,
  FollowedItem,
  ItemOutcome,
  SampleRow,
  TripInput,
  TripResponse,
} from '../../src/api-types';
import { api, ApiError, message, noteSendResult } from './api';
import { waitUntilSettled } from './job';
import { httpCell, itemDetail, JOB_CELLS, temperatureTone, utcIso, type Tone } from './format';
import { Button, Chip, Field, Problems, Section, Temperature } from './parts';
import { TABLE, TD, TH } from './ui';

/** The last job the run left still queued: once it settles, the run's writes are in. */
function lastPending(items: readonly FollowedItem[]): string | null {
  for (const item of items.toReversed()) {
    if (item.outcome === 'queued' && item.send.jobId) return item.send.jobId;
  }
  return null;
}

function noteItems(items: readonly FollowedItem[]): void {
  const failed = items.find((item) => item.send.outcome === 'failed' || item.send.status === 503);
  if (failed) noteSendResult(failed.send);
}

/**
 * Runs one request at a time and keeps its answer or its error. `after` runs when the answer arrives and once more
 * when `pending` names a job still queued and that job settles or polling gives up, so the lists show the final writes.
 */
function useRun<T>() {
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<T | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const settling = useRef<AbortController | null>(null);
  useEffect(() => () => settling.current?.abort(), []);
  const start = async (request: () => Promise<T>, after: () => void, pending: (answer: T) => string | null) => {
    settling.current?.abort();
    const controller = new AbortController();
    settling.current = controller;
    setBusy(true);
    setProblems([]);
    let answer: T;
    try {
      answer = await request();
      setData(answer);
      after();
    } catch (err) {
      setData(null);
      setProblems(err instanceof ApiError ? err.problems : [message(err)]);
      return;
    } finally {
      setBusy(false);
    }
    const jobId = pending(answer);
    if (!jobId) return;
    await waitUntilSettled(jobId, controller.signal).catch(() => {});
    if (!controller.signal.aborted) after();
  };
  return { busy, data, problems, start };
}

const OUTCOME_TONES: Record<ItemOutcome, Tone> = {
  stored: 'green',
  duplicate: 'green',
  conflict: 'amber',
  rejected: 'red',
  rate_limited: 'amber',
  job_failed: 'red',
  failed: 'gray',
  queued: 'amber',
  unavailable: 'gray',
};

/** No job exists when the webhook refused the payload, so that cell stays a quiet dash. */
const VERDICT_TONES: Record<SampleRow['verdict']['result'], Tone> = { pass: 'green', fail: 'red', not_verified: 'gray' };

function JobCell({ outcome }: { outcome: ItemOutcome }) {
  const label = JOB_CELLS[outcome];
  if (label === '–') return <span className="text-muted">–</span>;
  return <Chip tone={OUTCOME_TONES[outcome]}>{label}</Chip>;
}

export function SamplesPanel({ config, onChanged }: { config: AppConfig; onChanged: () => void }) {
  const run = useRun<{ rows: SampleRow[] }>();
  const samples = config.samples;
  const rows = run.data?.rows ?? [];
  const passed = rows.filter((row) => row.verdict.result === 'pass').length;
  const unverified = rows.filter((row) => row.verdict.result === 'not_verified').length;
  return (
    <Section
      id="samples"
      title="Send all samples"
      description={
        'error' in samples ? undefined : (
          <>
            Posts each of the {samples.count} payloads in <code>samples/sample-tive-payloads.json</code> as given, one after
            another, follows every job for up to 3 s after the last send, and checks the result against what the API
            should do.
          </>
        )
      }
      actions={
        'error' in samples ? undefined : (
          <Button disabled={run.busy} onClick={() =>
            run.start(api.samples, onChanged, ({ rows }) => {
              noteItems(rows);
              return lastPending(rows);
            })
          }>
            {run.busy ? 'Sending samples…' : 'Send all samples'}
          </Button>
        )
      }
    >
      {'error' in samples && <Problems problems={[`Samples unavailable: ${samples.error}`]} />}
      <Problems problems={run.problems} />
      {run.data && (
        <>
          <p className="text-sm">
            <span className={`font-semibold ${passed === rows.length ? 'text-cold-deep' : 'text-excursion'}`}>
              {passed} of {rows.length} as expected.
            </span>{' '}
            {unverified > 0 && <span className="font-semibold text-steel">{unverified} not verified. </span>}
            <span className="text-muted">A sample stored by an earlier run shows already stored, and passes.</span>
          </p>
          <div className="overflow-x-auto">
            <table className={TABLE}>
              <thead>
                <tr>
                  {['Sample', 'Expected', 'HTTP', 'Job', 'Detail', 'Result'].map((heading) => (
                    <th key={heading} className={TH}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.name}>
                    <td className={TD}>
                      <p className="font-medium">{row.name}</p>
                      <p className="text-muted">{row.description}</p>
                    </td>
                    <td className={`${TD} text-muted`}>{row.expected ?? 'no expectation'}</td>
                    <td className={`${TD} whitespace-nowrap tabular-nums`}>{httpCell(row.send)}</td>
                    <td className={TD}>
                      <JobCell outcome={row.outcome} />
                    </td>
                    <td className={`${TD} text-muted`}>{itemDetail(row)}</td>
                    <td className={TD}>
                      <Chip tone={VERDICT_TONES[row.verdict.result]}>{row.verdict.result.replace('_', ' ')}</Chip>
                      {/(transform checked|quarantined|;)/.test(row.verdict.actual) && (
                        <span className="mt-1 block text-xs text-muted">{row.verdict.actual}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Section>
  );
}

const TRIP_FIELDS: { name: Exclude<keyof TripInput, 'tripExcursion'>; label: (config: AppConfig) => string }[] = [
  { name: 'tripDeviceId', label: () => 'Device ID (IMEI)' },
  { name: 'tripDeviceName', label: () => 'Device name' },
  { name: 'tripReadings', label: (config) => `Readings (1–${config.limits.maxTripReadings})` },
  { name: 'tripIntervalMinutes', label: () => 'Interval (minutes)' },
  { name: 'tripStartLatitude', label: () => 'Start latitude' },
  { name: 'tripStartLongitude', label: () => 'Start longitude' },
  { name: 'tripEndLatitude', label: () => 'End latitude' },
  { name: 'tripEndLongitude', label: () => 'End longitude' },
  { name: 'tripBaseTemperatureC', label: () => 'Base temperature (°C)' },
  { name: 'tripSeed', label: () => 'Seed (blank: from the time)' },
];

function tripSummary(trip: TripResponse): string {
  const { counts } = trip;
  return [
    `${trip.items.length} sent`,
    `stored ${counts.stored}`,
    `already stored ${counts.duplicate}`,
    `conflict ${counts.conflict}`,
    `rejected ${counts.rejected}`,
    `rate limited ${counts.rate_limited}`,
    `failed ${counts.failed + counts.job_failed}`,
    `still queued or unknown ${counts.queued + counts.unavailable}`,
  ].join(' · ');
}

function shipmentLine(trip: TripResponse): string {
  if (!trip.shipment) return '';
  return 'error' in trip.shipment
    ? `Shipment readings unavailable: ${trip.shipment.error}`
    : `GET /api/shipments/${trip.shipmentId}/readings: ${trip.shipment.count} stored readings.`;
}

export function TripPanel({ config, onChanged }: { config: AppConfig; onChanged: () => void }) {
  const [values, setValues] = useState<TripInput>(config.tripDefaults);
  const run = useRun<TripResponse>();
  const { maxTripReadings, maxIntervalMinutes, excursionThresholdC } = config.limits;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run.start(() => api.trip(values), onChanged, ({ items }) => {
      noteItems(items);
      return lastPending(items);
    });
  };
  return (
    <Section
      id="trip"
      title="Simulate a trip"
      description={`Generates full Tive readings for one device moving from start to end, one interval apart and ending now: temperature drifting around the base, humidity, light, motion, a draining battery, and mostly GPS fixes with some Wi-Fi and cell. The same seed gives the same readings for the same end time. Up to ${maxTripReadings} readings, 1–${maxIntervalMinutes} minutes apart.`}
    >
      <form onSubmit={submit} className="rounded-lg border border-mist bg-white p-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {TRIP_FIELDS.map(({ name, label }) => (
            <Field
              key={name}
              label={label(config)}
              name={name}
              value={values[name]}
              onChange={(event) => setValues({ ...values, [name]: event.target.value })}
            />
          ))}
        </div>
        <label className="mt-4 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-excursion"
            checked={values.tripExcursion === 'on'}
            onChange={(event) => setValues({ ...values, tripExcursion: event.target.checked ? 'on' : '' })}
          />
          Include a temperature excursion (three readings above {excursionThresholdC} °C)
        </label>
        <Problems problems={run.problems} />
        <div className="mt-4">
          <Button type="submit" disabled={run.busy}>
            {run.busy ? 'Simulating…' : 'Simulate trip'}
          </Button>
        </div>
      </form>
      {run.data && (
        <>
          <p className="mt-5 text-sm font-semibold">{tripSummary(run.data)}</p>
          <p className="text-sm text-muted">
            Seed {run.data.seed}, shipment {run.data.shipmentId}. {shipmentLine(run.data)}
          </p>
          <div className="overflow-x-auto">
            <table className={TABLE}>
              <thead>
                <tr>
                  {['#', 'Time (UTC)', 'Temperature', 'Position', 'Method', 'HTTP', 'Job', 'Detail'].map((heading) => (
                    <th key={heading} className={TH}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {run.data.items.map((item, index) => (
                  <tr key={index} className={item.celsius > excursionThresholdC ? 'bg-excursion-soft/60' : undefined}>
                    <td className={`${TD} tabular-nums text-muted`}>{index + 1}</td>
                    <td className={`${TD} whitespace-nowrap tabular-nums`}>{utcIso(item.timestampMs)}</td>
                    <td className={`${TD} whitespace-nowrap`}>
                      <Temperature celsius={item.celsius} tone={temperatureTone(item.celsius)} />
                    </td>
                    <td className={`${TD} whitespace-nowrap tabular-nums`}>
                      {item.latitude}, {item.longitude}
                    </td>
                    <td className={TD}>{item.method}</td>
                    <td className={`${TD} whitespace-nowrap tabular-nums`}>{httpCell(item.send)}</td>
                    <td className={TD}>
                      <JobCell outcome={item.outcome} />
                    </td>
                    <td className={`${TD} text-muted`}>{itemDetail(item)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Section>
  );
}

function burstTone({ summary }: BurstResponse): Tone {
  if (summary.other > 0 || summary.skipped > 0) return 'red';
  return summary.rateLimited > 0 ? 'amber' : 'green';
}

export function BurstPanel({ config, onChanged }: { config: AppConfig; onChanged: () => void }) {
  const [count, setCount] = useState(String(config.limits.burstDefault));
  const run = useRun<BurstResponse>();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run.start(() => api.burst(count), onChanged, (answer) => answer.lastJobId);
  };
  const summary = run.data?.summary;
  const stats: [string, string | number][] = summary
    ? [
        ['Sent', `${summary.attempted} of ${summary.requested} in ${summary.elapsedMs} ms`],
        ['Accepted (202)', summary.accepted],
        ['Rate limited (429)', summary.rateLimited],
        ['Other', summary.other],
        ['Skipped (batch stopped)', summary.skipped],
        ['Latency min / median / max (sent only)', `${summary.minMs} / ${summary.medianMs} / ${summary.maxMs} ms`],
      ]
    : [];
  return (
    <Section
      id="burst"
      title="Burst"
      description={`Sends distinct generated readings as fast as possible, ${config.limits.burstConcurrency} at a time, to show rate limiting (429) and queueing. Jobs aren't followed one by one; the lists reload once the last one settles. Every request spends this sender's rate-limit allowance.`}
    >
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <Field
          label={`Readings (1–${config.limits.burstMax})`}
          className="w-44"
          name="burstCount"
          value={count}
          inputMode="numeric"
          onChange={(event) => setCount(event.target.value)}
        />
        <Button type="submit" disabled={run.busy}>
          {run.busy ? 'Sending…' : 'Send burst'}
        </Button>
      </form>
      <Problems problems={run.problems} />
      {run.data && summary && (
        <div className="mt-4 rounded-lg border border-mist bg-white p-4">
          <div className="flex items-center gap-2">
            <Chip tone={burstTone(run.data)}>
              {summary.skipped > 0
                ? 'Stopped early'
                : summary.other > 0
                  ? 'Some requests failed'
                  : summary.rateLimited > 0
                    ? 'Rate limited'
                    : 'All accepted'}
            </Chip>
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
            {stats.map(([term, value]) => (
              <div key={term}>
                <dt className="text-muted">{term}</dt>
                <dd className="font-medium tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {run.data.otherDetail && <p className="mt-3 text-sm text-excursion">First other answer: {run.data.otherDetail}</p>}
          {run.data.skippedDetail && <p className="mt-1 text-sm text-muted">Skipped: {run.data.skippedDetail.replace(/^not sent: /, '')}.</p>}
        </div>
      )}
    </Section>
  );
}
