import type { InspectResult, JobStatus, Reading } from './inspect.js';
import { getPreset, PRESETS, utcIso, type Field, type FormInput } from './mock-tive.js';
import type { Outcome, SendResult } from './send.js';

export interface JobView {
  status?: JobStatus;
  /** The job ID was already seen on this page and its job is completed again. */
  repeat?: boolean;
  reading?: InspectResult<Reading>;
  unavailable?: string;
}

export interface PageModel {
  target: string;
  values: FormInput;
  latest: InspectResult<{ readings: Reading[] }>;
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

const PANEL_COLORS: Record<Outcome, string> = { accepted: 'green', rejected: 'red', rate_limited: 'amber', failed: 'gray' };

const STYLE = `
body { font-family: system-ui, sans-serif; color: #1f2937; margin: 0; padding: 24px; }
main { max-width: 640px; margin: 0 auto; }
h1 { font-size: 1.25rem; margin: 0; }
h2 { font-size: .875rem; margin: 24px 0 4px; }
.intro { font-size: .875rem; color: #4b5563; margin: 4px 0 0; }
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
    ? `<p class="hint">Preset: ${chosen.label}. Expects ${chosen.expects}. Press Send to try it.</p>`
    : '';
  return `<div class="presets"><strong>Presets</strong><ul>${links}</ul>${note}</div>`;
}

function jobLines(jobId: string, job: JobView): string[] {
  if (job.unavailable !== undefined) return [`Result unavailable: ${job.unavailable}`];
  const status = job.status!;
  if (status.state === 'failed') return [`Job failed: ${shown(status.failure_reason)}`];
  if (status.state !== 'completed') {
    return [`Still queued after 3 s (${status.state}). Reload or check GET /api/jobs/${jobId}.`];
  }
  if (job.repeat) return ['Duplicate: same job as the previous send, nothing new stored'];
  if (status.outcome === 'duplicate') return ['duplicate · this reading was already stored, nothing new stored'];
  if (status.outcome === 'stored') {
    const lines = [`stored · reading ${shown(status.reading_uuid)} · device ${shown(status.device_uuid)}`];
    if (job.reading && !job.reading.ok) lines.push(`PAXAFE JSON unavailable: ${job.reading.detail}`);
    return lines;
  }
  return ['completed'];
}

function resultPanel(result: SendResult, job: JobView | undefined): string {
  const heading = [result.outcome, result.status, `${result.durationMs} ms`].filter((part) => part !== undefined);
  const lines = result.outcome === 'accepted' ? [`Job ID: ${result.jobId}`] : [result.detail ?? ''];
  if (result.outcome === 'accepted' && job) lines.push(...jobLines(result.jobId ?? '', job));
  return `<div class="result ${PANEL_COLORS[result.outcome]}"><strong>${escapeHtml(heading.join(' · '))}</strong>${lines
    .map((line) => `<div>${escapeHtml(line)}</div>`)
    .join('')}</div>`;
}

function paxafeBlocks(job: JobView | undefined): string {
  const payloads = job?.reading?.ok ? job.reading.data.payloads : null;
  if (!payloads) return '';
  return `<details open><summary>PAXAFE sensor</summary><pre>${json(payloads.paxafe_sensor)}</pre></details>
<details open><summary>PAXAFE location</summary><pre>${json(payloads.paxafe_location)}</pre></details>`;
}

function readingRow(reading: Reading): string {
  const coordinates = reading.location ? `${shown(reading.latitude)}, ${shown(reading.longitude)}` : 'no fix';
  const temperature = reading.temperature === null ? '–' : `${reading.temperature} °C`;
  const summary = [
    `${reading.device.name} (${reading.device.imei})`,
    utcIso(reading.timestamp) ?? '–',
    temperature,
    coordinates,
  ].join(' · ');
  const detail = reading.payloads
    ? `PAXAFE sensor ${json(reading.payloads.paxafe_sensor)}\nPAXAFE location ${json(reading.payloads.paxafe_location)}`
    : 'No PAXAFE JSON stored.';
  return `<details><summary>${escapeHtml(summary)}</summary><pre>${detail}</pre></details>`;
}

function latestReadings(latest: PageModel['latest']): string {
  let body: string;
  if (!latest.ok) body = `<p class="muted">Readings unavailable: ${escapeHtml(latest.detail)}</p>`;
  else if (latest.data.readings.length === 0) body = '<p class="muted">No readings stored yet.</p>';
  else body = latest.data.readings.map(readingRow).join('\n');
  return `<section class="readings"><h2>Latest stored readings</h2>${body}</section>`;
}

export function renderPage({
  target,
  values,
  latest,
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
<p class="intro">Sends one Tive reading to ${escapeHtml(target)}. Nothing is checked here: the API validates.</p>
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
${latestReadings(latest)}
</main>
</body>
</html>
`;
}
