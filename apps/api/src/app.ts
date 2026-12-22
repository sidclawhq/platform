import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { Config } from './config.js';
import { registerPlugins } from './server-plugins.js';

/** Returns the reason production must not start with this configuration, or null. */
export function findFatalConfigError(config: Config): string | null {
  if (config.environment !== 'production') return null;
  if (!config.sessionSecret) return 'Missing required configuration: SESSION_SECRET';
  if (config.sessionSecret.length < 32) return 'SESSION_SECRET must be at least 32 characters';
  // PUBLIC_API_URL (or API_PUBLIC_URL) is required in production because
  // /tenant/info embeds its value into dashboard copy-paste snippets. Deriving
  // from request headers under trustProxy=true is a host-header-injection
  // credential-leak primitive — refuse to boot without an explicit override.
  if (!process.env['PUBLIC_API_URL'] && !process.env['API_PUBLIC_URL']) {
    return 'Missing required configuration: PUBLIC_API_URL (or API_PUBLIC_URL)';
  }
  return null;
}

export interface AppHooks {
  /** Called just before each response is sent. Must not throw or block. */
  beforeSend?: (request: FastifyRequest) => void;
}

export async function buildApp(config: Config, hooks: AppHooks = {}): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: 1_048_576,
    trustProxy: true,
    logger: {
      level: config.environment === 'production' ? 'info' : 'debug',
      transport: config.environment !== 'production'
        ? { target: 'pino-pretty', options: { colorize: true } }
        : undefined,
    },
    genReqId: (req) => (req.headers['x-request-id'] as string) ?? randomUUID(),
  });
  const { beforeSend } = hooks;
  if (beforeSend) app.addHook('onSend', async (request) => beforeSend(request));
  await registerPlugins(app);
  return app;
}
