import { setTimeout as delay } from 'node:timers/promises';
import fastifyFormbody from '@fastify/formbody';
import fastifyHelmet from '@fastify/helmet';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { createPasswordGate, rejectCrossSite } from './auth.js';
import type { Config } from './config.js';
import { createInspectClient, JOB_ID_PATTERN, UUID_PATTERN, waitForJob, type InspectClient } from './inspect.js';
import { buildTivePayload, FORM_DEFAULTS, formInput, getPreset, parseForm, type FormInput } from './mock-tive.js';
import { BURST_CONCURRENCY, BURST_MAX, countOutcomes, sendAndFollow, sendConcurrently, summarizeBurst, type RunDeps } from './runs.js';
import { RESULT_ID_PATTERN, ResultStore } from './results.js';
import { EXPECTATIONS, judgeSample, loadSamples, sampleBody, type Sample } from './samples.js';
import { apiUrl, sendPayload as realSendPayload, webhookUrl } from './send.js';
import { generateTrip, parseTripInput, TRIP_DEFAULTS, tripInput, tripShipmentId, type TripOptions } from './trip.js';
import { renderPage, type JobView, type PageModel } from './views.js';

/** Overrides for tests. */
export interface AppDeps {
  sendPayload?: typeof realSendPayload;
  inspect?: InspectClient;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  loadSamples?: () => Sample[];
}

const LATEST_READINGS = 10;
const LATEST_QUARANTINED = 10;
const SEEN_JOBS_KEPT = 20;
const SHIPMENT_READINGS = 50;
export const BURST_DEVICE_ID = '356938035643809';

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function presetName(value: unknown): string {
  return getPreset(value) ? text(value) : '';
}

/** The page's own record of job IDs whose job completed; it comes from the client, so only well-formed IDs are kept. */
function parseSeenJobs(value: unknown): string[] {
  return text(value)
    .split(',')
    .filter((id) => JOB_ID_PATTERN.test(id))
    .slice(-SEEN_JOBS_KEPT);
}

export const PRETTY_JSON_MAX = 64 * 1024;
export const PRETTY_JSON_MAX_DEPTH = 64;

/** Deepest bracket nesting in the text, ignoring brackets inside strings. */
export function jsonDepth(text: string): number {
  let depth = 0;
  let deepest = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') deepest = Math.max(deepest, ++depth);
    else if (c === '}' || c === ']') depth--;
  }
  return deepest;
}

/**
 * Indented copy of the body. Indentation grows with nesting, so deeply nested input could indent into megabytes:
 * past the depth limit it stays as sent without being indented, and the output cap is a second limit.
 */
export function prettyJson(body: string): string {
  if (jsonDepth(body) > PRETTY_JSON_MAX_DEPTH) return body;
  try {
    const pretty = JSON.stringify(JSON.parse(body), null, 2);
    return pretty.length <= PRETTY_JSON_MAX ? pretty : body;
  } catch {
    return body;
  }
}

export async function buildApp(config: Config, deps: AppDeps = {}): Promise<FastifyInstance> {
  const sendPayload = deps.sendPayload ?? realSendPayload;
  const inspect = deps.inspect ?? createInspectClient(config);
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => delay(ms));
  const target = webhookUrl(config.API_URL).href;
  const docsUrl = apiUrl(config.PUBLIC_API_URL ?? config.API_URL, 'docs').href;
  // Read on use, so a missing samples file only disables Send all samples instead of stopping the server.
  const samples = (): { ok: true; samples: Sample[] } | { ok: false; detail: string } => {
    try {
      return { ok: true, samples: (deps.loadSamples ?? loadSamples)() };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  };
  const runDeps: RunDeps = { send: (body) => sendPayload(body, config), getJob: inspect.getJob, sleep, now };

  const app = Fastify({ logger: true, bodyLimit: 16_384 });
  app.addHook('onRequest', createPasswordGate(config.SENDER_PASSWORD));
  app.addHook('onRequest', rejectCrossSite);
  await app.register(fastifyFormbody);
  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        styleSrc: ["'unsafe-inline'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
      },
    },
  });

  // A response finishing after close() began would otherwise leave its keep-alive socket open, so close() would
  // wait for the keep-alive timeout and the shutdown guard would exit 1.
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
  });
  app.addHook('onSend', async (_request, reply) => {
    if (closing) reply.header('connection', 'close');
  });

  type Model = Omit<PageModel, 'target' | 'docsUrl' | 'queueDashboardUrl' | 'latest' | 'quarantine' | 'samples' | 'values' | 'tripValues'> &
    Partial<Pick<PageModel, 'values' | 'tripValues'>>;
  const page = async (reply: FastifyReply, status: number, model: Model) => {
    const sampleList = samples();
    const [latest, quarantine] = await Promise.all([
      inspect.listReadings(LATEST_READINGS),
      inspect.listQuarantine(LATEST_QUARANTINED),
    ]);
    const html = renderPage({
      target,
      docsUrl,
      queueDashboardUrl: config.QUEUE_DASHBOARD_URL,
      latest,
      quarantine,
      samples: sampleList.ok ? { count: sampleList.samples.length } : { error: sampleList.detail },
      values: { ...FORM_DEFAULTS },
      tripValues: { ...TRIP_DEFAULTS },
      ...model,
    });
    // Each page shows live results, so a browser must never redisplay an older copy.
    return reply.code(status).type('text/html; charset=utf-8').header('cache-control', 'no-store').send(html);
  };

  // Post/Redirect/Get: a finished send redirects to a page that shows it, so refreshing never sends again.
  // Input errors redirect too, and their page keeps its 4xx/5xx status.
  const results = new ResultStore<{ status: number; model: Model }>(now);
  const showResult = (reply: FastifyReply, model: Model, status = 200) =>
    reply.code(303).header('location', `/?result=${results.put({ status, model })}`).send();

  async function jobView(jobId: string, seenJobs: string[]): Promise<JobView> {
    const result = await waitForJob(jobId, { getJob: inspect.getJob, sleep, now });
    if (!result.ok) return { unavailable: result.detail };
    const status = result.data;
    if (status.state !== 'completed') return { status };
    if (seenJobs.includes(jobId)) return { status, repeat: true };
    if (status.outcome === 'stored' && status.reading_uuid) {
      return { status, reading: await inspect.getReading(status.reading_uuid) };
    }
    return { status };
  }

  /** Sends the JSON text as-is, follows its job, and renders the outcome with the form as submitted. */
  async function sendAndRender(reply: FastifyReply, body: string, values: FormInput, preset: string, seen: string[]) {
    const result = await sendPayload(body, config);
    let job: JobView | undefined;
    let seenJobs = seen;
    if (result.outcome === 'accepted' && result.jobId) {
      job = await jobView(result.jobId, seen);
      // Only a completed job counts as seen, so a later "same job" message always means a first write happened.
      const outcome = job.status?.state === 'completed' ? job.status.outcome : null;
      if (outcome === 'stored' || outcome === 'duplicate') {
        seenJobs = [...seen.filter((id) => id !== result.jobId), result.jobId].slice(-SEEN_JOBS_KEPT);
      }
    }
    return showResult(reply, { values, preset, result, job, lastBody: body, seenJobs, sentJson: prettyJson(body) });
  }

  app.get<{ Querystring: Record<string, unknown> }>('/', (request, reply) => {
    const resultId = text(request.query.result);
    if (resultId !== '') {
      const stored = RESULT_ID_PATTERN.test(resultId) ? results.get(resultId) : undefined;
      if (stored) return page(reply, stored.status, stored.model);
      return page(reply, 200, { seenJobs: [], notice: 'That result is no longer kept; nothing was sent again.' });
    }
    const preset = presetName(request.query.preset);
    return page(reply, 200, { values: { ...(getPreset(preset)?.values ?? FORM_DEFAULTS) }, preset, seenJobs: [] });
  });

  app.post('/send', async (request, reply) => {
    const fields = (request.body ?? {}) as Record<string, unknown>;
    const values = formInput(fields);
    const preset = presetName(fields.preset);
    // Compact JSON has no newlines, so carrying it through a form field for Resend can't alter it.
    const body = JSON.stringify(buildTivePayload(parseForm(values), now(), getPreset(preset)?.overrides));
    return sendAndRender(reply, body, values, preset, parseSeenJobs(fields.seenJobs));
  });

  app.post('/resend', async (request, reply) => {
    const fields = (request.body ?? {}) as Record<string, unknown>;
    const values = formInput(fields);
    const preset = presetName(fields.preset);
    const seenJobs = parseSeenJobs(fields.seenJobs);
    const lastBody = text(fields.lastBody);
    if (lastBody.trim() === '') return showResult(reply, { values, preset, seenJobs, notice: 'Nothing to resend' }, 400);
    return sendAndRender(reply, lastBody, values, preset, seenJobs);
  });

  app.post('/samples', async (_request, reply) => {
    const sampleList = samples();
    if (!sampleList.ok) return showResult(reply, {}, 500);
    const items = await sendAndFollow(sampleList.samples.map(sampleBody), runDeps);
    const rows = sampleList.samples.map((sample, index) => {
      const item = items[index]!;
      const expectation = EXPECTATIONS[sample.name];
      return { sample, expectation, item, verdict: judgeSample(expectation, item) };
    });
    return showResult(reply, { sampleRun: { rows } });
  });

  app.post('/trip', async (request, reply) => {
    const tripValues = tripInput(request.body);
    const parsed = parseTripInput(tripValues, now());
    if (!parsed.ok) return showResult(reply, { tripValues, tripErrors: parsed.errors }, 400);
    const payloads = generateTrip(parsed.options, now());
    const items = await sendAndFollow(payloads.map((payload) => JSON.stringify(payload)), runDeps);
    const counts = countOutcomes(items);
    const shipmentId = tripShipmentId(parsed.options.seed);
    const shipment =
      counts.stored + counts.duplicate > 0 ? await inspect.listShipmentReadings(shipmentId, SHIPMENT_READINGS) : undefined;
    return showResult(reply, { tripValues, tripRun: { options: parsed.options, shipmentId, items, counts, shipment } });
  });

  app.post('/burst', async (request, reply) => {
    const burstCount = text((request.body as Record<string, unknown> | undefined)?.burstCount).trim();
    const count = Number(burstCount);
    if (burstCount === '' || !Number.isInteger(count) || count < 1 || count > BURST_MAX) {
      return showResult(reply, { burstCount, burstError: `Count must be a whole number from 1 to ${BURST_MAX}` }, 400);
    }
    const options: TripOptions = {
      deviceId: BURST_DEVICE_ID,
      deviceName: 'BURST',
      readings: count,
      intervalMinutes: 1,
      start: { latitude: 42.3601, longitude: -71.0589 },
      end: { latitude: 33.749, longitude: -84.388 },
      baseTemperatureC: 5,
      excursion: false,
      seed: now() % 2 ** 32,
    };
    const bodies = generateTrip(options, now()).map((payload) => JSON.stringify(payload));
    const started = performance.now();
    const results = await sendConcurrently(bodies, runDeps.send, BURST_CONCURRENCY);
    const summary = summarizeBurst(results, Math.round(performance.now() - started));
    const otherDetail = results.find((result) => result.status !== 202 && result.status !== 429)?.detail;
    return showResult(reply, { burstCount, burst: { summary, otherDetail } });
  });

  app.post<{ Params: { uuid: string } }>('/quarantine/:uuid/replay', async (request, reply) => {
    const { uuid } = request.params;
    const result = await inspect.replayQuarantined(uuid);
    const job = result.outcome === 'accepted' && result.jobId ? await jobView(result.jobId, []) : undefined;
    return showResult(reply, { replay: { uuid, result, job } });
  });

  app.get<{ Params: { uuid: string }; Querystring: Record<string, unknown> }>(
    '/readings/:uuid/paxafe.json',
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const { uuid } = request.params;
      if (!UUID_PATTERN.test(uuid)) return reply.code(400).send({ error: 'invalid reading uuid' });
      const doc = text(request.query.doc);
      if (doc !== '' && doc !== 'sensor' && doc !== 'location') {
        return reply.code(400).send({ error: 'doc must be sensor or location' });
      }
      const reading = await inspect.getReading(uuid);
      if (!reading.ok) {
        return reply.code(reading.detail.startsWith('404') ? 404 : 502).send({ error: reading.detail });
      }
      const payloads = reading.data.payloads;
      if (!payloads) return reply.code(404).send({ error: 'no PAXAFE JSON stored for this reading' });
      const body =
        doc === 'sensor'
          ? payloads.paxafe_sensor
          : doc === 'location'
            ? payloads.paxafe_location
            : { paxafe_sensor: payloads.paxafe_sensor, paxafe_location: payloads.paxafe_location };
      if (text(request.query.download) === '1') {
        const name = `paxafe-${doc === '' ? '' : `${doc}-`}${uuid.toLowerCase()}.json`;
        reply.header('content-disposition', `attachment; filename="${name}"`);
      }
      return reply.type('application/json; charset=utf-8').send(`${JSON.stringify(body, null, 2)}\n`);
    },
  );

  app.get('/health', () => ({ status: 'ok' }));

  return app;
}
