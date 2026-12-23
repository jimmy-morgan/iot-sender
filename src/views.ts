import type { Field, FieldErrors, FormInput } from './mock-tive.js';
import type { Outcome, SendResult } from './send.js';

export interface PageModel {
  target: string;
  values: FormInput;
  errors?: FieldErrors;
  result?: SendResult;
  sentJson?: string;
}

const LABELS: Record<Field, string> = {
  deviceId: 'Device ID (IMEI)',
  deviceName: 'Device name',
  temperatureC: 'Temperature (°C)',
  humidityPct: 'Humidity (%)',
  batteryPct: 'Battery (%)',
  latitude: 'Latitude',
  longitude: 'Longitude',
};

const NUMERIC: ReadonlySet<Field> = new Set(['temperatureC', 'humidityPct', 'batteryPct', 'latitude', 'longitude']);

const PANEL_COLORS: Record<Outcome, string> = { accepted: 'green', rejected: 'red', rate_limited: 'amber', failed: 'gray' };

const STYLE = `
body { font-family: system-ui, sans-serif; color: #1f2937; margin: 0; padding: 24px; }
main { max-width: 640px; margin: 0 auto; }
h1 { font-size: 1.25rem; margin: 0; }
.intro { font-size: .875rem; color: #4b5563; margin: 4px 0 0; }
form { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 16px; }
label { font-size: .875rem; }
input { display: block; width: 100%; box-sizing: border-box; border: 1px solid #9ca3af; border-radius: 4px; padding: 4px 8px; font: inherit; }
input.invalid { border: 2px solid #dc2626; }
.field-error { font-size: .75rem; color: #b91c1c; }
.wide { grid-column: span 2; }
.hint { font-size: .75rem; color: #6b7280; margin: 0; }
.actions { display: flex; align-items: center; gap: 16px; }
button { background: #1d4ed8; color: #fff; border: 0; border-radius: 4px; padding: 8px 16px; font: inherit; cursor: pointer; }
.actions a { font-size: .875rem; color: #1d4ed8; }
.form-errors { border: 1px solid #dc2626; background: #fef2f2; color: #991b1b; border-radius: 4px; padding: 8px; font-size: .875rem; }
.result { margin-top: 16px; border: 1px solid; border-radius: 4px; padding: 12px; }
.result strong { display: block; }
.result div { font-size: .875rem; overflow-wrap: anywhere; }
.green { border-color: #16a34a; background: #f0fdf4; color: #166534; }
.red { border-color: #dc2626; background: #fef2f2; color: #991b1b; }
.amber { border-color: #d97706; background: #fffbeb; color: #92400e; }
.gray { border-color: #4b5563; background: #f3f4f6; color: #1f2937; }
details { margin-top: 12px; }
summary { font-size: .875rem; font-weight: 600; }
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

function input(field: Field, values: FormInput, errors: FieldErrors): string {
  const error = errors[field];
  return `<label>${LABELS[field]}<input name="${field}" value="${escapeHtml(values[field])}"${
    NUMERIC.has(field) ? ' inputmode="decimal"' : ''
  }${error ? ' class="invalid" aria-invalid="true"' : ''}>${
    error ? `<span class="field-error">${escapeHtml(error)}</span>` : ''
  }</label>`;
}

function resultPanel(result: SendResult): string {
  const heading = [result.outcome, result.status, `${result.durationMs} ms`].filter((part) => part !== undefined);
  const detail = result.outcome === 'accepted' ? `Job ID: ${result.jobId}` : (result.detail ?? '');
  return `<div class="result ${PANEL_COLORS[result.outcome]}"><strong>${escapeHtml(heading.join(' · '))}</strong><div>${escapeHtml(detail)}</div></div>`;
}

export function renderPage({ target, values, errors = {}, result, sentJson }: PageModel): string {
  const errorCount = Object.keys(errors).length;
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
<p class="intro">Sends one Tive reading to ${escapeHtml(target)}. The time is taken when you press Send.</p>
<form method="post" action="/send">
${input('deviceId', values, errors)}
${input('deviceName', values, errors)}
${input('temperatureC', values, errors)}
${input('humidityPct', values, errors)}
${input('batteryPct', values, errors)}
<div></div>
${input('latitude', values, errors)}
${input('longitude', values, errors)}
<p class="wide hint">Leave temperature, humidity or battery blank to send null.</p>
${
  errorCount > 0
    ? `<div class="wide form-errors">Not sent: fix the ${errorCount} field${errorCount === 1 ? '' : 's'} marked above.</div>`
    : ''
}
<div class="wide actions"><button type="submit">Send</button><a href="/">Reset to defaults</a></div>
</form>
${result ? resultPanel(result) : ''}
${
  sentJson
    ? `<details open><summary>Payload sent</summary><pre>${escapeHtml(sentJson)}</pre></details>`
    : ''
}
</main>
</body>
</html>
`;
}
