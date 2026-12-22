import { timingSafeEqual } from 'node:crypto';
import { FastifyInstance } from 'fastify';
import { runDueJobs } from '../jobs/schedule.js';

/** Daily maintenance for serverless hosting. Vercel Cron sends CRON_SECRET as a bearer token. */
export async function cronRoutes(app: FastifyInstance) {
  app.get('/internal/cron', { schema: { hide: true } }, async (request, reply) => {
    const secret = process.env['CRON_SECRET'];
    const expected = Buffer.from(`Bearer ${secret}`);
    const given = Buffer.from(request.headers.authorization ?? '');
    if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return reply.status(404).send({ error: 'not_found', message: 'Not found', status: 404 });
    }
    const result = await runDueJobs({ force: true });
    return reply.status(result.failed.length ? 500 : 200).send(result);
  });
}
