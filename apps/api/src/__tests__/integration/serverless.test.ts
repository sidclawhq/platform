import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { prisma } from '../../db/client.js';
import { runDueJobs, JOBS } from '../../jobs/schedule.js';
import { processWebhookDeliveries } from '../../jobs/webhook-delivery.js';
import { WebhookService } from '../../services/webhook-service.js';
import { registerPlugins } from '../../server-plugins.js';

vi.mock('../../lib/url-safety.js', async (original) => ({
  ...(await original<typeof import('../../lib/url-safety.js')>()),
  safeFetch: vi.fn(async () => new Response('ok', { status: 200 })),
}));
const { safeFetch } = await import('../../lib/url-safety.js');

let app: FastifyInstance;
let tenantId: string;

beforeAll(async () => {
  app = Fastify();
  await registerPlugins(app);
  await app.ready();
});
afterAll(() => app.close());

beforeEach(async () => {
  vi.mocked(safeFetch).mockClear();
  await prisma.backgroundJob.deleteMany();
  tenantId = (await prisma.tenant.create({ data: { name: 'T', slug: `t-${randomUUID()}`, plan: 'free', settings: {} } })).id;
  await prisma.webhookEndpoint.create({
    data: { tenant_id: tenantId, url: 'https://example.com/hook', secret: 's', events: ['agent.suspended'], is_active: true },
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await prisma.webhookDelivery.deleteMany();
  await prisma.webhookEndpoint.deleteMany({ where: { tenant_id: tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
});

describe('jobs without timers', () => {
  it('runs each job once when two instances check at the same moment', async () => {
    const [a, b] = await Promise.all([runDueJobs(), runDueJobs()]);
    expect([...a.ran, ...b.ran].sort()).toEqual(JOBS.map((j) => j.type).sort());
    expect([...a.failed, ...b.failed]).toEqual([]);
  });

  it('skips jobs that are not due, unless forced', async () => {
    await runDueJobs();
    expect((await runDueJobs()).ran).toEqual([]);
    expect((await runDueJobs({ force: true })).ran).toHaveLength(JOBS.length);
  });

  it('protects the cron route', async () => {
    const call = (authorization?: string) =>
      app.inject({ url: '/internal/cron', headers: authorization ? { authorization } : {} });
    expect((await call('Bearer undefined')).statusCode).toBe(404); // no secret configured
    vi.stubEnv('CRON_SECRET', 'right');
    expect((await call()).statusCode).toBe(404);
    expect((await call('Bearer wrong')).statusCode).toBe(404);
    expect((await call('Bearer right')).statusCode).toBe(200);
  });
});

describe('webhooks', () => {
  const dispatch = () => new WebhookService(prisma).dispatch(tenantId, 'agent.suspended', { a: 1 });

  it('waits for the worker on a long-running server, then sends once', async () => {
    await dispatch();
    expect(safeFetch).not.toHaveBeenCalled();
    await Promise.all([processWebhookDeliveries(), processWebhookDeliveries()]);
    expect(safeFetch).toHaveBeenCalledTimes(1);
  });

  it('sends immediately and only once on serverless', async () => {
    vi.stubEnv('VERCEL', '1');
    await Promise.all([dispatch(), processWebhookDeliveries()]);
    await processWebhookDeliveries();
    expect(safeFetch).toHaveBeenCalledTimes(1);
    expect((await prisma.webhookDelivery.findFirst())?.status).toBe('delivered');
  });
});

describe('OAuth state', () => {
  it('accepts the callback only from the browser that started the login', async () => {
    vi.stubEnv('GITHUB_CLIENT_ID', 'id');
    vi.stubEnv('GITHUB_CLIENT_SECRET', 'secret');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 500 }));
    const login = await app.inject({ url: '/api/v1/auth/login/github' });
    const state = new URL(login.headers.location as string).searchParams.get('state');
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const url = `/api/v1/auth/callback/github?code=c&state=${state}`;

    expect((await app.inject({ url })).headers.location).toContain('invalid_state');
    expect(fetchMock).not.toHaveBeenCalled();
    // The right browser gets past the state check, to the (failing) code exchange.
    expect((await app.inject({ url, headers: { cookie } })).headers.location).toContain('auth_failed');
    expect(fetchMock).toHaveBeenCalled();
    fetchMock.mockRestore();
  });

  it('returns a signed-in user to the dashboard, not to the API', async () => {
    vi.stubEnv('GITHUB_CLIENT_ID', 'id');
    vi.stubEnv('GITHUB_CLIENT_SECRET', 'secret');
    const email = `${randomUUID()}@example.com`;
    const user = await prisma.user.create({
      data: { tenant_id: tenantId, email, name: 'U', role: 'admin', auth_provider: 'github', auth_provider_id: '1' },
    });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      Response.json(String(url).includes('access_token') ? { access_token: 't' }
        : String(url).endsWith('/user/emails') ? [{ email, primary: true, verified: true }]
        : { id: 1, name: 'U', login: 'u', email }));
    const login = await app.inject({ url: '/api/v1/auth/login/github?redirect_uri=%2Fdashboard%2Fagents' });
    const state = new URL(login.headers.location as string).searchParams.get('state');
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    const done = await app.inject({ url: `/api/v1/auth/callback/github?code=c&state=${state}`, headers: { cookie } });
    fetchMock.mockRestore();
    await prisma.session.deleteMany({ where: { user_id: user.id } });
    await prisma.user.delete({ where: { id: user.id } });

    expect(done.headers.location).toBe('http://localhost:3000/dashboard/agents');
    expect(String(done.headers['set-cookie'])).toContain('session=');
  });
});
