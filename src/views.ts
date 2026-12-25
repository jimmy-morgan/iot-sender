import type { InspectResult, JobStatus, Quarantined, Reading } from './inspect.js';
import { getPreset, PRESETS, utcIso, type Field, type FormInput } from './mock-tive.js';
import { BURST_CONCURRENCY, BURST_DEFAULT, BURST_MAX, itemOutcome, type BurstSummary, type RunCounts, type RunItem } from './runs.js';
import type { Expectation, Sample, SampleVerdict } from './samples.js';
import type { Outcome, SendResult } from './send.js';
import {
  EXCURSION_THRESHOLD_C,
  MAX_INTERVAL_MINUTES,
  MAX_TRIP_READINGS,
  type TripField,
  type TripInput,
  type TripOptions,
} from './trip.js';

export interface JobView {
  status?: JobStatus;
  /** The job ID was already seen on this page and its job is completed again. */
  repeat?: boolean;
  reading?: InspectResult<Reading>;
  unavailable?: string;
}

export interface SampleRow {
  sample: Sample;
  expectation: Expectation | undefined;
  item: RunItem;
  verdict: SampleVerdict;
}

export interface TripRun {
  options: TripOptions;
  shipmentId: string;
  items: RunItem[];
  counts: RunCounts;
  shipment?: InspectResult<{ readings: Reading[] }>;
}

export const README_LINKS = [
  { label: 'API README', href: 'https://github.com/jimmy-morgan/iot-api#readme' },
  { label: 'Sender README', href: 'https://github.com/jimmy-morgan/iot-sender#readme' },
] as const;

export interface PageModel {
  target: string;
  docsUrl: string;
  queueDashboardUrl?: string;
  values: FormInput;
  tripValues: TripInput;
  samples: { count: number } | { error: string };
  latest: InspectResult<{ readings: Reading[] }>;
  quarantine: InspectResult<{ quarantined: Quarantined[] }>;
  sampleRun?: { rows: SampleRow[] };
  tripErrors?: string[];
  tripRun?: TripRun;
  burstCount?: string;
  burstError?: string;
  burst?: { summary: BurstSummary; otherDetail?: string };
  replay?: { uuid: string; result: SendResult; job?: JobView };
  preset?: string;
  result?: SendResult;
  job?: JobView;
  lastBody?: string;
  seenJobs?: string[];
  sentJson?: string;
  notice?: string;
}

const LABELS: Record<Field, string> = {
  deviceId: 'Device ID (IMEI)',
  deviceName: 'Device name',
  temperatureC: 'Temperature (°C)',
  humidityPct: 'Humidity (%)',
  batteryPct: 'Battery (%)',
  timestampMs: 'Timestamp (ms)',
  latitude: 'Latitude',
  longitude: 'Longitude',
};

const NUMERIC: ReadonlySet<Field> = new Set([
  'temperatureC',
  'humidityPct',
  'batteryPct',
  'timestampMs',
  'latitude',
  'longitude',
]);

const TRIP_LABELS: Record<Exclude<TripField, 'tripExcursion'>, string> = {
  tripDeviceId: 'Device ID (IMEI)',
  tripDeviceName: 'Device name',
  tripReadings: `Readings (1–${MAX_TRIP_READINGS})`,
  tripIntervalMinutes: 'Interval (minutes)',
  tripStartLatitude: 'Start latitude',
  tripStartLongitude: 'Start longitude',
  tripEndLatitude: 'End latitude',
  tripEndLongitude: 'End longitude',
  tripBaseTemperatureC: 'Base temperature (°C)',
  tripSeed: 'Seed (blank: from the time)',
};

export const CONFLICT_LINE =
  'Conflict · a different reading for this device and timestamp is already stored; this one was quarantined';

const PANEL_COLORS: Record<Outcome, string> = { accepted: 'green', rejected: 'red', rate_limited: 'amber', failed: 'gray' };

const STYLE = `
body { font-family: system-ui, sans-serif; color: #1f2937; margin: 0; padding: 24px; }
main { max-width: 960px; margin: 0 auto; }
section { margin-top: 32px; border-top: 1px solid #d1d5db; }
section > h2 { font-size: 1rem; margin: 16px 0 4px; }
table { width: 100%; border-collapse: collapse; font-size: .8125rem; margin-top: 12px; }
th, td { text-align: left; border-bottom: 1px solid #e5e7eb; padding: 4px 6px; vertical-align: top; overflow-wrap: break-word; }
th { white-space: nowrap; }
th { background: #f3f4f6; }
td.pass { color: #166534; font-weight: 600; }
td.fail { color: #991b1b; font-weight: 600; }
tr.excursion td { background: #fef2f2; }
.summary { font-size: .875rem; margin: 8px 0 0; }
.inline { display: flex; align-items: end; gap: 12px; margin-top: 12px; }
.inline label { max-width: 200px; }
.checkbox { display: flex; align-items: center; gap: 8px; }
.checkbox input { width: auto; }
.quarantine details { margin: 0; border-top: 1px solid #d1d5db; padding: 4px 0; }
.quarantine summary { font-weight: 400; overflow-wrap: anywhere; }
.quarantine form { display: block; margin: 4px 0 8px; }
h1 { font-size: 1.25rem; margin: 0; }
h2 { font-size: .875rem; margin: 24px 0 4px; }
.intro { font-size: .875rem; color: #4b5563; margin: 4px 0 0; }
.links { font-size: .875rem; margin: 8px 0 0; display: flex; gap: 16px; }
.links a { color: #1d4ed8; }
.presets { font-size: .875rem; margin-top: 12px; }
.presets ul { margin: 0; padding-left: 20px; }
.presets a { color: #1d4ed8; }
form { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 16px; }
label { font-size: .875rem; }
input { display: block; width: 100%; box-sizing: border-box; border: 1px solid #9ca3af; border-radius: 4px; padding: 4px 8px; font: inherit; }
.wide { grid-column: span 2; }
.hint { font-size: .75rem; color: #6b7280; margin: 0; }
.actions { display: flex; align-items: center; gap: 16px; }
button { background: #1d4ed8; color: #fff; border: 0; border-radius: 4px; padding: 8px 16px; font: inherit; cursor: pointer; }
button.secondary { background: #fff; color: #1d4ed8; border: 1px solid #1d4ed8; }
.actions a { font-size: .875rem; color: #1d4ed8; }
.result { margin-top: 16px; border: 1px solid; border-radius: 4px; padding: 12px; }
.result strong { display: block; }
.result div { font-size: .875rem; overflow-wrap: anywhere; }
.green { border-color: #16a34a; background: #f0fdf4; color: #166534; }
.red { border-color: #dc2626; background: #fef2f2; color: #991b1b; }
.amber { border-color: #d97706; background: #fffbeb; color: #92400e; }
.gray { border-color: #4b5563; background: #f3f4f6; color: #1f2937; }
details { margin-top: 12px; }
summary { font-size: .875rem; font-weight: 600; }
.readings details { margin: 0; border-top: 1px solid #d1d5db; padding: 4px 0; }
.readings summary { font-weight: 400; overflow-wrap: anywhere; }
.muted { font-size: .875rem; color: #4b5563; margin: 0; }
pre { font-size: .75rem; background: #f3f4f6; border: 1px solid #d1d5db; padding: 8px; overflow: auto; }
`;

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function json(value: unknown): string {
  return escapeHtml(JSON.stringify(value, null, 2) ?? 'null');
}

function shown(value: unknown): string {
  return value === null || value === undefined ? '–' : String(value);
}

function input(field: Field, values: FormInput): string {
  return `<label>${LABELS[field]}<input name="${field}" value="${escapeHtml(values[field])}"${
    NUMERIC.has(field) ? ' inputmode="decimal"' : ''
  }></label>`;
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
}

function presetList(selected: string): string {
  const links = Object.entries(PRESETS)
    .map(([name, preset]) => `<li><a href="/?preset=${name}">${preset.label}</a> · expects ${preset.expects}</li>`)
    .join('');
  const chosen = getPreset(selected);
  const note = chosen
    ? `<p class="hint">Preset: ${chosen.label}. Expects ${chosen.expects}. Press Send to try it.</p>${
        chosen.note ? `<p class="hint">${escapeHtml(chosen.note)}</p>` : ''
      }`
    : '';
  return `<div class="presets"><strong>Presets</strong><ul>${links}</ul>${note}</div>`;
}

function storedAs(status: JobStatus): string {
  return status.reading_uuid ? ` · stored reading ${status.reading_uuid}` : '';
}

function jobLines(jobId: string, job: JobView): string[] {
  if (job.unavailable !== undefined) return [`Result unavailable: ${job.unavailable}`];
  const status = job.status!;
  if (status.state === 'failed') return [`Job failed: ${shown(status.failure_reason)}`];
  if (status.state !== 'completed') {
    return [`Still queued after 3 s (${status.state}). Reload or check GET /api/jobs/${jobId}.`];
  }
  if (job.repeat) return ['Duplicate: same job as the previous send, nothing new stored'];
  if (status.outcome === 'duplicate') {
    return [`duplicate · this reading was already stored, nothing new stored${storedAs(status)}`];
  }
  if (status.outcome === 'conflict') return [`${CONFLICT_LINE}${storedAs(status)}`];
  if (status.outcome === 'stored') {
    const lines = [`stored · reading ${shown(status.reading_uuid)} · device ${shown(status.device_uuid)}`];
    if (job.reading && !job.reading.ok) lines.push(`PAXAFE JSON unavailable: ${job.reading.detail}`);
    return lines;
  }
  return ['completed'];
}

function resultPanel(result: SendResult, job: JobView | undefined): string {
  const conflict = job?.status?.state === 'completed' && job.status.outcome === 'conflict' && !job.repeat;
  const heading = [result.outcome, result.status, `${result.durationMs} ms`].filter((part) => part !== undefined);
  const lines = result.outcome === 'accepted' ? [`Job ID: ${result.jobId}`] : [result.detail ?? ''];
  if (result.outcome === 'accepted' && job) lines.push(...jobLines(result.jobId ?? '', job));
  return `<div class="result ${conflict ? 'amber' : PANEL_COLORS[result.outcome]}"><strong>${escapeHtml(heading.join(' · '))}</strong>${lines
    .map((line) => `<div>${escapeHtml(line)}</div>`)
    .join('')}</div>`;
}

export function paxafeLinks(uuid: string): string {
  const base = `/readings/${encodeURIComponent(uuid)}/paxafe.json`;
  const links = [
    { label: 'View JSON', href: base, newTab: true },
    { label: 'Download JSON', href: `${base}?download=1` },
    { label: 'Download sensor', href: `${base}?doc=sensor&download=1` },
    { label: 'Download location', href: `${base}?doc=location&download=1` },
  ];
  return `<p class="links">${links
    .map(({ label, href, newTab }) =>
      newTab
        ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
        : `<a href="${escapeHtml(href)}" download>${label}</a>`,
    )
    .join('')}</p>`;
}

function paxafeBlocks(job: JobView | undefined): string {
  const reading = job?.reading?.ok ? job.reading.data : null;
  if (!reading?.payloads) return '';
  return `<details open><summary>PAXAFE sensor</summary><pre>${json(reading.payloads.paxafe_sensor)}</pre></details>
<details open><summary>PAXAFE location</summary><pre>${json(reading.payloads.paxafe_location)}</pre></details>
${paxafeLinks(reading.uuid)}`;
}

function httpCell(send: SendResult): string {
  return send.status === undefined ? send.outcome : `${send.status} ${send.outcome}`;
}

const JOB_CELLS: Record<ReturnType<typeof itemOutcome>, string> = {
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

function itemDetail(item: RunItem): string {
  const outcome = itemOutcome(item);
  const status = item.job?.ok ? item.job.data : undefined;
  switch (outcome) {
    case 'stored':
      return `reading ${shown(status?.reading_uuid)}`;
    case 'duplicate':
      return `nothing new stored${storedAs(status!)}`;
    case 'conflict':
      return `a different reading for this device and timestamp is already stored; this one was quarantined${storedAs(status!)}`;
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

function cells(values: string[], tag = 'td'): string {
  return values.map((value) => `<${tag}>${escapeHtml(value)}</${tag}>`).join('');
}

function samplesSection(samples: PageModel['samples'], run: PageModel['sampleRun']): string {
  if ('error' in samples) {
    return `<section class="samples"><h2>Send all samples</h2>
<p class="muted">Samples unavailable: ${escapeHtml(samples.error)}</p></section>`;
  }
  let results = '';
  if (run) {
    const passed = run.rows.filter((row) => row.verdict.pass).length;
    const rows = run.rows
      .map(
        ({ sample, expectation, item, verdict }) =>
          `<tr>${cells([
            sample.name,
            sample.description,
            expectation?.note ?? 'no expectation',
            httpCell(item.send),
            JOB_CELLS[itemOutcome(item)],
            itemDetail(item),
          ])}<td class="${verdict.pass ? 'pass' : 'fail'}">${verdict.pass ? 'pass' : `fail (${escapeHtml(verdict.actual)})`}</td></tr>`,
      )
      .join('\n');
    results = `<p class="summary"><strong>${passed} of ${run.rows.length} as expected.</strong> A sample stored by an earlier run shows "already stored" and passes.</p>
<table><thead><tr>${cells(['Sample', 'Description', 'Expected', 'HTTP', 'Job', 'Detail', 'Result'], 'th')}</tr></thead>
<tbody>${rows}</tbody></table>`;
  }
  return `<section class="samples"><h2>Send all samples</h2>
<p class="muted">Posts each of the ${samples.count} payloads in <code>samples/sample-tive-payloads.json</code> as given, one after another, follows every job for up to 3 s after the last send, and compares the result with what the API should do.</p>
<form method="post" action="/samples" class="inline"><button type="submit">Send all samples</button></form>
${results}</section>`;
}

function tripInputField(field: Exclude<TripField, 'tripExcursion'>, values: TripInput): string {
  return `<label>${TRIP_LABELS[field]}<input name="${field}" value="${escapeHtml(values[field])}"></label>`;
}

function tripResults(run: TripRun): string {
  const { counts, options } = run;
  const summary = [
    `${run.items.length} sent`,
    `stored ${counts.stored}`,
    `already stored ${counts.duplicate}`,
    `conflict ${counts.conflict}`,
    `rejected ${counts.rejected}`,
    `rate limited ${counts.rate_limited}`,
    `failed ${counts.failed + counts.job_failed}`,
    `still queued or unknown ${counts.queued + counts.unavailable}`,
  ].join(' · ');
  const rows = run.items
    .map((item, index) => {
      const payload = JSON.parse(item.body) as {
        EntryTimeEpoch: number;
        Temperature: { Celsius: number };
        Location: { Latitude: number; Longitude: number; LocationMethod: string };
      };
      const celsius = payload.Temperature.Celsius;
      return `<tr${celsius > EXCURSION_THRESHOLD_C ? ' class="excursion"' : ''}>${cells([
        String(index + 1),
        utcIso(payload.EntryTimeEpoch) ?? '–',
        `${celsius} °C`,
        `${payload.Location.Latitude}, ${payload.Location.Longitude}`,
        payload.Location.LocationMethod,
        httpCell(item.send),
        JOB_CELLS[itemOutcome(item)],
        itemDetail(item),
      ])}</tr>`;
    })
    .join('\n');
  let shipment = '';
  if (run.shipment) {
    shipment = run.shipment.ok
      ? `GET /api/shipments/${run.shipmentId}/readings: ${run.shipment.data.readings.length} stored readings.`
      : `Shipment readings unavailable: ${run.shipment.detail}`;
  }
  return `<p class="summary"><strong>${escapeHtml(summary)}</strong></p>
<p class="muted">Seed ${options.seed}, shipment ${escapeHtml(run.shipmentId)}. ${escapeHtml(shipment)}</p>
<table><thead><tr>${cells(['#', 'Time (UTC)', 'Temperature', 'Position', 'Method', 'HTTP', 'Job', 'Detail'], 'th')}</tr></thead>
<tbody>${rows}</tbody></table>`;
}

function tripSection(values: TripInput, errors: string[] | undefined, run: TripRun | undefined): string {
  const fields = (Object.keys(TRIP_LABELS) as (keyof typeof TRIP_LABELS)[])
    .map((field) => tripInputField(field, values))
    .join('\n');
  const errorPanel = errors?.length
    ? `<div class="wide result red">${errors.map((error) => `<div>${escapeHtml(error)}</div>`).join('')}</div>`
    : '';
  return `<section class="trip"><h2>Simulate a trip</h2>
<p class="muted">Generates full Tive readings for one device moving from start to end, one interval apart and ending now: temperature drifting around the base, humidity, light, motion, a draining battery, and mostly GPS fixes with some Wi-Fi and cell. The same seed gives the same readings for the same end time. Readings are sent one after another (at most ${MAX_TRIP_READINGS}, interval 1–${MAX_INTERVAL_MINUTES} minutes).</p>
<form method="post" action="/trip">
${fields}
<label class="checkbox wide"><input type="checkbox" name="tripExcursion" value="on"${values.tripExcursion ? ' checked' : ''}>Include a temperature excursion (three readings above ${EXCURSION_THRESHOLD_C} °C)</label>
${errorPanel}
<div class="wide actions"><button type="submit">Simulate trip</button></div>
</form>
${run ? tripResults(run) : ''}</section>`;
}

function burstSection(count: string, error: string | undefined, burst: PageModel['burst']): string {
  let result = '';
  if (burst) {
    const { summary } = burst;
    const lines = [
      `${summary.total} sent in ${summary.elapsedMs} ms`,
      `202: ${summary.accepted}`,
      `429: ${summary.rateLimited}`,
      `other: ${summary.other}`,
      `latency min ${summary.minMs} / median ${summary.medianMs} / max ${summary.maxMs} ms`,
    ];
    const color = summary.other > 0 ? 'red' : summary.rateLimited > 0 ? 'amber' : 'green';
    result = `<div class="result ${color}"><strong>${escapeHtml(lines.join(' · '))}</strong>${
      burst.otherDetail ? `<div>First other answer: ${escapeHtml(burst.otherDetail)}</div>` : ''
    }</div>`;
  }
  return `<section class="burst"><h2>Burst</h2>
<p class="muted">Sends distinct generated readings as fast as possible, ${BURST_CONCURRENCY} at a time, to show rate limiting (429) and queueing. Jobs are not followed. Every request spends this sender's rate-limit bucket.</p>
<form method="post" action="/burst" class="inline">
<label>Readings (1–${BURST_MAX})<input name="burstCount" value="${escapeHtml(count)}" inputmode="numeric"></label>
<button type="submit">Send burst</button>
</form>
${error ? `<div class="result red"><div>${escapeHtml(error)}</div></div>` : ''}
${result}</section>`;
}

function quarantineRow(item: Quarantined): string {
  const summary = [
    item.stage,
    item.reason,
    item.device_imei ?? 'no IMEI',
    `received ${item.receive_count}×`,
    `last ${item.last_received_at ?? '–'}`,
    ...(item.replayed_at ? [`replayed ${item.replayed_at}${item.replay_job_id ? ` (${item.replay_job_id})` : ''}`] : []),
  ].join(' · ');
  const action =
    item.stage === 'conflict'
      ? '<p class="hint">A conflict is kept for review and cannot be replayed.</p>'
      : `<form method="post" action="/quarantine/${encodeURIComponent(item.uuid)}/replay"><button type="submit" class="secondary">Replay</button></form>`;
  return `<details><summary>${escapeHtml(summary)}</summary>${action}<pre>${json(item.body)}</pre></details>`;
}

function replayPanel(replay: NonNullable<PageModel['replay']>): string {
  return `<p class="summary">Replay of ${escapeHtml(replay.uuid)}:</p>${resultPanel(replay.result, replay.job)}${paxafeBlocks(replay.job)}`;
}

function quarantineSection(quarantine: PageModel['quarantine'], replay: PageModel['replay']): string {
  let body: string;
  if (!quarantine.ok) body = `<p class="muted">Quarantine unavailable: ${escapeHtml(quarantine.detail)}</p>`;
  else if (quarantine.data.quarantined.length === 0) body = '<p class="muted">Nothing quarantined.</p>';
  else body = quarantine.data.quarantined.map(quarantineRow).join('\n');
  return `<section class="quarantine"><h2>Quarantine</h2>
<p class="muted">Payloads the API refused (validation), could not transform, or found conflicting with a stored reading, newest first. Replay sends a stored payload through the pipeline again.</p>
${replay ? replayPanel(replay) : ''}
${body}</section>`;
}

function readingRow(reading: Reading): string {
  const coordinates = reading.location ? `${shown(reading.latitude)}, ${shown(reading.longitude)}` : 'no fix';
  const temperature = reading.temperature === null ? '–' : `${reading.temperature} °C`;
  const extras = [
    reading.probe_temperature === undefined || reading.probe_temperature === null
      ? undefined
      : `probe ${reading.probe_temperature} °C`,
    reading.shipment_id ? `shipment ${reading.shipment_id}` : undefined,
    reading.quality_flags?.length ? `flags: ${reading.quality_flags.join(', ')}` : undefined,
  ].filter((part) => part !== undefined);
  const summary = [
    `${reading.device.name} (${reading.device.imei})`,
    utcIso(reading.timestamp) ?? '–',
    temperature,
    coordinates,
    ...extras,
  ].join(' · ');
  const detail = reading.payloads
    ? `PAXAFE sensor ${json(reading.payloads.paxafe_sensor)}\nPAXAFE location ${json(reading.payloads.paxafe_location)}`
    : 'No PAXAFE JSON stored.';
  return `<details><summary>${escapeHtml(summary)}</summary><pre>${detail}</pre>${reading.payloads ? paxafeLinks(reading.uuid) : ''}</details>`;
}

function latestReadings(latest: PageModel['latest']): string {
  let body: string;
  if (!latest.ok) body = `<p class="muted">Readings unavailable: ${escapeHtml(latest.detail)}</p>`;
  else if (latest.data.readings.length === 0) body = '<p class="muted">No readings stored yet.</p>';
  else body = latest.data.readings.map(readingRow).join('\n');
  return `<section class="readings"><h2>Latest stored readings</h2>
<p class="muted">The last 10 readings, with probe temperature, shipment and quality flags when present.</p>
${body}</section>`;
}

function linkBar(docsUrl: string, queueDashboardUrl: string | undefined): string {
  const dashboard = queueDashboardUrl ? [{ label: 'Queue dashboard', href: queueDashboardUrl }] : [];
  const links = [{ label: 'API docs (OpenAPI)', href: docsUrl }, ...dashboard, ...README_LINKS]
    .map(({ label, href }) => `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`)
    .join('');
  return `<nav class="links">${links}</nav>`;
}

export function renderPage({
  target,
  docsUrl,
  queueDashboardUrl,
  values,
  tripValues,
  samples,
  latest,
  quarantine,
  sampleRun,
  tripErrors,
  tripRun,
  burstCount = String(BURST_DEFAULT),
  burstError,
  burst,
  replay,
  preset = '',
  result,
  job,
  lastBody = '',
  seenJobs = [],
  sentJson,
  notice,
}: PageModel): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mock Tive sender</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>Mock Tive sender</h1>
<p class="intro">Generates Tive webhook payloads and sends them to ${escapeHtml(target)}: one reading from the form, all provided samples, a simulated trip, or a burst. Results come from the API's job, readings and quarantine endpoints.</p>
${linkBar(docsUrl, queueDashboardUrl)}
<section class="single"><h2>Send one reading</h2>
${presetList(preset)}
<form method="post" action="/send">
${input('deviceId', values)}
${input('deviceName', values)}
${input('temperatureC', values)}
${input('humidityPct', values)}
${input('batteryPct', values)}
${input('timestampMs', values)}
${input('latitude', values)}
${input('longitude', values)}
${hidden('preset', preset)}
${hidden('lastBody', lastBody)}
${hidden('seenJobs', seenJobs.join(','))}
<p class="wide hint">Leave a number blank to send null. Leave Timestamp blank to use the time of Send. Nothing is checked here: the API validates.</p>
${notice ? `<div class="wide result red"><div>${escapeHtml(notice)}</div></div>` : ''}
<div class="wide actions"><button type="submit">Send</button>${
    lastBody ? '<button type="submit" class="secondary" formaction="/resend">Resend last payload</button>' : ''
  }<a href="/">Reset to defaults</a></div>
</form>
${result ? resultPanel(result, job) : ''}
${paxafeBlocks(job)}
${sentJson ? `<details><summary>Payload sent</summary><pre>${escapeHtml(sentJson)}</pre></details>` : ''}
</section>
${samplesSection(samples, sampleRun)}
${tripSection(tripValues, tripErrors, tripRun)}
${burstSection(burstCount, burstError, burst)}
${quarantineSection(quarantine, replay)}
${latestReadings(latest)}
</main>
</body>
</html>
`;
}
