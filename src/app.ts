import { setTimeout as delay } from 'node:timers/promises';
import fastifyFormbody from '@fastify/formbody';
import fastifyHelmet from '@fastify/helmet';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { Config } from './config.js';
import { createInspectClient, JOB_ID_PATTERN, waitForJob, type InspectClient } from './inspect.js';
import { buildTivePayload, FORM_DEFAULTS, formInput, getPreset, parseForm, type FormInput } from './mock-tive.js';
import { sendPayload as realSendPayload, webhookUrl } from './send.js';
import { renderPage, type JobView, type PageModel } from './views.js';

/** Overrides for tests. */
export interface AppDeps {
  sendPayload?: typeof realSendPayload;
  inspect?: InspectClient;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const LATEST_READINGS = 10;
const SEEN_JOBS_KEPT = 20;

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

function prettyJson(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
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

  const app = Fastify({ logger: true, bodyLimit: 16_384 });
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

  const page = async (reply: FastifyReply, status: number, model: Omit<PageModel, 'target' | 'latest'>) => {
    const latest = await inspect.listReadings(LATEST_READINGS);
    return reply.code(status).type('text/html; charset=utf-8').send(renderPage({ target, latest, ...model }));
  };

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
    return page(reply, 200, { values, preset, result, job, lastBody: body, seenJobs, sentJson: prettyJson(body) });
  }

  app.get<{ Querystring: Record<string, unknown> }>('/', (request, reply) => {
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
    if (lastBody.trim() === '') return page(reply, 400, { values, preset, seenJobs, notice: 'Nothing to resend' });
    return sendAndRender(reply, lastBody, values, preset, seenJobs);
  });

  app.get('/health', () => ({ status: 'ok' }));

  return app;
}
