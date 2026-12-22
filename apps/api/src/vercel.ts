import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from './config.js';
import { buildApp, findFatalConfigError } from './app.js';
import { runInBackground } from './lib/background.js';
import { runDueJobs } from './jobs/schedule.js';

// Entry point for Vercel Functions: no listener and no timers.
const JOB_CHECK_INTERVAL_MS = 30_000;
let lastJobCheck = 0;

async function start(): Promise<FastifyInstance> {
  // Outside production the API offers a login without a password. Never deploy that.
  if (process.env['NODE_ENV'] !== 'production') throw new Error('NODE_ENV must be production');
  const config = loadConfig();
  const fatal = findFatalConfigError(config);
  if (fatal) throw new Error(fatal);

  const app = await buildApp(config, { beforeSend: checkJobs });
  await app.ready();
  return app;
}

/** Only for signed-in callers, so that bots can't keep the database awake. */
function checkJobs(request: { tenantId?: string }): void {
  if (!request.tenantId || Date.now() - lastJobCheck < JOB_CHECK_INTERVAL_MS) return;
  lastJobCheck = Date.now();
  runInBackground(runDueJobs());
}

let ready: Promise<FastifyInstance> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  ready ??= start().catch((error) => {
    ready = undefined; // let the next request try again
    throw error;
  });
  const app = await ready;
  await new Promise<void>((resolve) => {
    res.once('close', resolve);
    app.server.emit('request', req, res);
  });
}
