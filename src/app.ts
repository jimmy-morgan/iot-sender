import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import fastifyHelmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { checkApi, type ApiStatus } from './api-status.js';
import type { AppConfig, BurstResponse, SampleRow, SendResponse, TripItem, TripResponse } from './api-types.js';
import { createPasswordGate, rejectCrossSite } from './auth.js';
import type { Config } from './config.js';
import { createInspectClient, UUID_PATTERN, type InspectClient, type InspectResult } from './inspect.js';
import { buildTivePayload, FORM_DEFAULTS, formInput, getPreset, parseForm, PRESETS } from './mock-tive.js';
import {
  BURST_CONCURRENCY,
  BURST_DEFAULT,
  BURST_MAX,
  countOutcomes,
  itemOutcome,
  batchGuard,
  sendAndFollow,
  sendConcurrently,
  summarizeBurst,
  wasSkipped,
  type RunDeps,
  type RunItem,
} from './runs.js';
import { EXPECTATIONS, judgeSample, loadSamples, sampleBody, type Sample, type StoredReading } from './samples.js';
import { apiUrl, sendPayload as realSendPayload, webhookUrl } from './send.js';
import {
  EXCURSION_THRESHOLD_C,
  generateTrip,
  MAX_INTERVAL_MINUTES,
  MAX_TRIP_READINGS,
  parseTripInput,
  TRIP_DEFAULTS,
  tripInput,
  tripShipmentId,
  type TripOptions,
} from './trip.js';

/** Overrides for tests. */
export interface AppDeps {
  sendPayload?: typeof realSendPayload;
  inspect?: InspectClient;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  loadSamples?: () => Sample[];
  /** The built React client; `vite build` writes it next to the compiled server. */
  clientDir?: string;
  checkApi?: (config: Config) => Promise<ApiStatus>;
}

const LATEST_READINGS = 10;
const LATEST_QUARANTINED = 10;
const SHIPMENT_READINGS = 50;
export const BURST_DEVICE_ID = '356938035643809';

export const README_LINKS = [
  { label: 'API README', href: 'https://github.com/jimmy-morgan/iot-api#readme' },
  { label: 'Sender README', href: 'https://github.com/jimmy-morgan/iot-sender#readme' },
];

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function fields(body: unknown): Record<string, unknown> {
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

/** The HTTP status for an inspection failure: bad input stays 400, the API's 404 passes through, anything else is 502. */
function failureStatus(detail: string): number {
  if (detail.startsWith('invalid ')) return 400;
  return detail.startsWith('404') ? 404 : 502;
}

function relay<T>(reply: FastifyReply, result: InspectResult<T>) {
  return result.ok ? result.data : reply.code(failureStatus(result.detail)).send({ error: result.detail });
}

function tripItem(item: RunItem): TripItem {
  const payload = JSON.parse(item.body) as {
    EntryTimeEpoch: number;
    Temperature: { Celsius: number };
    Location: { Latitude: number; Longitude: number; LocationMethod: string };
  };
  return {
    timestampMs: payload.EntryTimeEpoch,
    celsius: payload.Temperature.Celsius,
    latitude: payload.Location.Latitude,
    longitude: payload.Location.Longitude,
    method: payload.Location.LocationMethod,
    send: item.send,
    job: item.job,
    outcome: itemOutcome(item),
  };
}

export async function buildApp(config: Config, deps: AppDeps = {}): Promise<FastifyInstance> {
  const sendPayload = deps.sendPayload ?? realSendPayload;
  const inspect = deps.inspect ?? createInspectClient(config);
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => delay(ms));
  const checkApiStatus = deps.checkApi ?? checkApi;
  const clientDir = deps.clientDir ?? fileURLToPath(new URL('./client/', import.meta.url));
  // Read on use, so a missing samples file only disables Send all samples instead of stopping the server.
  const samples = (): { ok: true; samples: Sample[] } | { ok: false; detail: string } => {
    try {
      return { ok: true, samples: (deps.loadSamples ?? loadSamples)() };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  };
  const runDeps: RunDeps = { send: (body, stop) => sendPayload(body, config, stop), getJob: inspect.getJob, sleep, now };

  const app = Fastify({ logger: true, bodyLimit: 16_384 });
  app.addHook('onRequest', createPasswordGate(config.SENDER_PASSWORD));
  app.addHook('onRequest', rejectCrossSite);
  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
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
  app.addHook('onSend', async (request, reply) => {
    if (closing) reply.header('connection', 'close');
    // Everything but the content-hashed bundles is live data, so a browser must never reuse an older copy.
    if (!request.url.startsWith('/assets/')) reply.header('cache-control', 'no-store');
  });

  if (existsSync(`${clientDir}/index.html`)) {
    await app.register(fastifyStatic, {
      root: clientDir,
      setHeaders: (res, path) => {
        if (path.includes('/assets/')) res.header('cache-control', 'public, max-age=31536000, immutable');
      },
    });
  } else {
    app.get('/', (_request, reply) =>
      reply.code(503).type('text/plain; charset=utf-8').send('The client is not built: run npm run build.'),
    );
  }

  app.get('/api/config', (): AppConfig => {
    const sampleList = samples();
    return {
      target: webhookUrl(config.API_URL).href,
      docsUrl: apiUrl(config.PUBLIC_API_URL ?? config.API_URL, 'docs').href,
      queueDashboardUrl: config.QUEUE_DASHBOARD_URL ?? null,
      readmeLinks: README_LINKS,
      formDefaults: { ...FORM_DEFAULTS },
      presets: Object.entries(PRESETS).map(([name, preset]) => ({
        name,
        label: preset.label,
        expects: preset.expects,
        note: preset.note ?? null,
        values: { ...preset.values },
      })),
      tripDefaults: { ...TRIP_DEFAULTS },
      samples: sampleList.ok ? { count: sampleList.samples.length } : { error: sampleList.detail },
      limits: {
        burstDefault: BURST_DEFAULT,
        burstMax: BURST_MAX,
        burstConcurrency: BURST_CONCURRENCY,
        maxTripReadings: MAX_TRIP_READINGS,
        maxIntervalMinutes: MAX_INTERVAL_MINUTES,
        excursionThresholdC: EXCURSION_THRESHOLD_C,
      },
    };
  });

  // Sends answer as soon as the webhook does; the client follows the job through /api/jobs/:job_id.
  app.post('/api/send', async (request): Promise<SendResponse> => {
    const body = fields(request.body);
    const values = formInput(fields(body.values));
    const preset = getPreset(body.preset);
    const payload = JSON.stringify(buildTivePayload(parseForm(values), now(), preset?.overrides));
    return { result: await sendPayload(payload, config), body: payload };
  });

  app.post('/api/resend', async (request, reply) => {
    const payload = text(fields(request.body).body);
    if (payload.trim() === '') return reply.code(400).send({ error: 'Nothing to resend' });
    return { result: await sendPayload(payload, config), body: payload } satisfies SendResponse;
  });

  app.get<{ Params: { job_id: string } }>('/api/jobs/:job_id', async (request, reply) =>
    relay(reply, await inspect.getJob(request.params.job_id)),
  );

  app.get('/api/readings', async (_request, reply) => relay(reply, await inspect.listReadings(LATEST_READINGS)));

  app.get('/api/status', (): Promise<ApiStatus> => checkApiStatus(config));

  app.get('/api/pipeline', async (_request, reply) => relay(reply, await inspect.getPipeline()));

  app.get<{ Params: { uuid: string } }>('/api/readings/:uuid', async (request, reply) =>
    relay(reply, await inspect.getReading(request.params.uuid)),
  );

  app.get('/api/quarantine', async (_request, reply) => relay(reply, await inspect.listQuarantine(LATEST_QUARANTINED)));

  app.get<{ Params: { uuid: string } }>('/api/quarantine/:uuid', async (request, reply) =>
    relay(reply, await inspect.getQuarantined(request.params.uuid)),
  );

  app.post<{ Params: { uuid: string } }>('/api/quarantine/:uuid/replay', async (request) => ({
    result: await inspect.replayQuarantined(request.params.uuid),
  }));

  app.post('/api/samples', async (_request, reply) => {
    const sampleList = samples();
    if (!sampleList.ok) return reply.code(500).send({ error: sampleList.detail });
    const guard = batchGuard(now);
    const items = await sendAndFollow(sampleList.samples.map(sampleBody), runDeps, guard);
    // Samples with transform expectations are checked against what was actually stored.
    const readings = await Promise.all(
      sampleList.samples.map(async (sample, index): Promise<StoredReading> => {
        const uuid = items[index]!.job?.ok ? items[index]!.job.data.reading_uuid : null;
        if (!EXPECTATIONS[sample.name]?.reading || !uuid) return undefined;
        const found = await inspect.getReading(uuid, guard.signal);
        return found.ok ? found.data : null;
      }),
    );
    const rows: SampleRow[] = sampleList.samples.map((sample, index) => {
      const item = items[index]!;
      const expectation = EXPECTATIONS[sample.name];
      return {
        name: sample.name,
        description: sample.description,
        expected: expectation?.note ?? null,
        send: item.send,
        job: item.job,
        outcome: itemOutcome(item),
        verdict: judgeSample(expectation, item, readings[index]),
      };
    });
    return { rows };
  });

  app.post('/api/trip', async (request, reply) => {
    const parsed = parseTripInput(tripInput(request.body), now());
    if (!parsed.ok) return reply.code(400).send({ errors: parsed.errors });
    const payloads = generateTrip(parsed.options, now());
    const guard = batchGuard(now);
    const items = await sendAndFollow(
      payloads.map((payload) => JSON.stringify(payload)),
      runDeps,
      guard,
    );
    const counts = countOutcomes(items);
    const shipmentId = tripShipmentId(parsed.options.seed);
    const shipment =
      counts.stored + counts.duplicate > 0
        ? await inspect.listShipmentReadings(shipmentId, SHIPMENT_READINGS, guard.signal)
        : null;
    return {
      seed: parsed.options.seed,
      shipmentId,
      items: items.map(tripItem),
      counts,
      shipment: shipment && (shipment.ok ? { count: shipment.data.readings.length } : { error: shipment.detail }),
    } satisfies TripResponse;
  });

  app.post('/api/burst', async (request, reply) => {
    const raw = fields(request.body).count;
    const count = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > BURST_MAX) {
      return reply.code(400).send({ error: `Count must be a whole number from 1 to ${BURST_MAX}` });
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
    const results = await sendConcurrently(bodies, runDeps.send, BURST_CONCURRENCY, runDeps.now);
    return {
      summary: summarizeBurst(results, Math.round(performance.now() - started)),
      otherDetail:
        results.find((result) => !wasSkipped(result) && result.status !== 202 && result.status !== 429)?.detail ??
        null,
      skippedDetail: results.find(wasSkipped)?.detail ?? null,
      lastJobId: results.findLast((result) => result.outcome === 'accepted' && result.jobId)?.jobId ?? null,
    } satisfies BurstResponse;
  });

  app.get<{ Params: { uuid: string }; Querystring: Record<string, unknown> }>(
    '/readings/:uuid/paxafe.json',
    async (request, reply) => {
      const { uuid } = request.params;
      if (!UUID_PATTERN.test(uuid)) return reply.code(400).send({ error: 'invalid reading uuid' });
      const doc = text(request.query.doc);
      if (doc !== '' && doc !== 'sensor' && doc !== 'location') {
        return reply.code(400).send({ error: 'doc must be sensor or location' });
      }
      const reading = await inspect.getReading(uuid);
      if (!reading.ok) return reply.code(failureStatus(reading.detail)).send({ error: reading.detail });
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
