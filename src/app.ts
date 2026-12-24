import fastifyFormbody from '@fastify/formbody';
import fastifyHelmet from '@fastify/helmet';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { Config } from './config.js';
import { buildTivePayload, FORM_DEFAULTS, formInput, parseForm } from './mock-tive.js';
import { sendPayload as realSendPayload, webhookUrl } from './send.js';
import { renderPage, type PageModel } from './views.js';

/** Overrides for tests. */
export interface AppDeps {
  sendPayload?: typeof realSendPayload;
  now?: () => number;
}

export async function buildApp(config: Config, deps: AppDeps = {}): Promise<FastifyInstance> {
  const sendPayload = deps.sendPayload ?? realSendPayload;
  const now = deps.now ?? Date.now;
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

  const page = (reply: FastifyReply, status: number, model: Omit<PageModel, 'target'>) =>
    reply.code(status).type('text/html; charset=utf-8').send(renderPage({ target, ...model }));

  app.get('/', (_request, reply) => page(reply, 200, { values: { ...FORM_DEFAULTS } }));

  app.post('/send', async (request, reply) => {
    const values = formInput(request.body);
    const parsed = parseForm(values);
    if ('errors' in parsed) return page(reply, 400, { values, errors: parsed.errors });

    const payload = buildTivePayload(parsed.values, now());
    const result = await sendPayload(payload, config);
    return page(reply, 200, { values, result, sentJson: JSON.stringify(payload, null, 2) });
  });

  app.get('/health', () => ({ status: 'ok' }));

  return app;
}
