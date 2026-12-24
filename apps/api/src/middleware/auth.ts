import { runInBackground } from '../lib/background.js';
import fp from 'fastify-plugin';
import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import * as cookie from 'cookie';
import { prisma } from '../db/client.js';
import { SessionManager } from '../auth/session.js';
import { UnauthorizedError, ForbiddenError } from '../errors.js';
import { ADMIN_ONLY_ROUTES, HANDLER_AUTH_ROUTES, ROUTE_SCOPES, SESSION_ONLY_ROUTES } from '@sidclaw/shared/scopes';

const sessionManager = new SessionManager(prisma);

// Only registered method + template pairs confer authority. Fastify's
// automatic HEAD handler inherits its GET policy, including role checks.
const scopeByRoute = new Map(Object.entries(ROUTE_SCOPES));
const adminKeyRoutes = new Set(ADMIN_ONLY_ROUTES);
const sessionOnly = new Set(SESSION_ONLY_ROUTES);
const handlerAuth = new Set(HANDLER_AUTH_ROUTES);

function allowsKey(route: string, scopes: unknown): scopes is string[] {
  if (!Array.isArray(scopes) || !scopes.every(s => typeof s === 'string')) return false;
  const required = scopeByRoute.get(route);
  if (!required && !adminKeyRoutes.has(route)) return false;
  return scopes.includes('admin') || scopes.includes('*') || (!!required && scopes.includes(required));
}

// Session roles are independent of API-key scopes. Every operation outside
// these two explicit sets requires an administrator session.
const memberReads = new Set([
  'GET /api/v1/agents', 'GET /api/v1/agents/:id',
  'GET /api/v1/policies', 'GET /api/v1/policies/:id', 'GET /api/v1/policies/:id/versions',
  'GET /api/v1/traces', 'GET /api/v1/traces/:id', 'GET /api/v1/traces/:traceId/verify',
  'GET /api/v1/approvals', 'GET /api/v1/approvals/:id', 'GET /api/v1/approvals/count',
  'GET /api/v1/approvals/:id/status', 'GET /api/v1/dashboard/overview',
  'GET /api/v1/search', 'GET /api/v1/tenant/info',
]);
const reviewRoutes = new Set([
  'POST /api/v1/policies/test',
  'GET /api/v1/traces/export', 'GET /api/v1/traces/:traceId/export', 'GET /api/v1/audit/export',
  'POST /api/v1/approvals/:id/approve', 'POST /api/v1/approvals/:id/deny',
]);

function allowsSession(route: string, role: string): boolean {
  if (!scopeByRoute.has(route) && !adminKeyRoutes.has(route) && !sessionOnly.has(route)) return false;
  if (role === 'admin') return true;
  if (role === 'reviewer') return memberReads.has(route) || reviewRoutes.has(route);
  return role === 'viewer' && memberReads.has(route);
}

async function authPluginImpl(app: FastifyInstance) {
  app.addHook('onRequest', async (request: FastifyRequest, _reply: FastifyReply) => {
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const route = `${method} ${request.routeOptions.url}`;
    if (handlerAuth.has(route)) return;

    // Method 1: API key auth (for SDK)
    const authHeader = request.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      const rawKey = authHeader.slice(7);
      const keyHash = createHash('sha256').update(rawKey).digest('hex');

      const apiKey = await prisma.apiKey.findUnique({
        where: { key_hash: keyHash },
        include: { tenant: true },
      });

      if (!apiKey) {
        throw new UnauthorizedError('Invalid API key');
      }

      if (apiKey.expires_at && apiKey.expires_at <= new Date()) {
        throw new UnauthorizedError('API key has expired');
      }

      request.tenantId = apiKey.tenant_id;
      request.tenantPlan = apiKey.tenant.plan;

      const scopes = apiKey.scopes;
      if (!allowsKey(route, scopes)) {
        throw new ForbiddenError('API key does not have the required scope');
      }
      request.apiKeyId = apiKey.id;
      request.apiKeyScopes = scopes;

      // Debounced last_used_at update (once per minute per key)
      const oneMinuteAgo = new Date(Date.now() - 60000);
      if (!apiKey.last_used_at || apiKey.last_used_at < oneMinuteAgo) {
        runInBackground(prisma.apiKey.update({
          where: { id: apiKey.id },
          data: { last_used_at: new Date() },
        }));
      }

      return;
    }

    // Method 2: Session auth (for dashboard)
    const cookies = cookie.parse(request.headers.cookie ?? '');
    const sessionId = cookies['session'];
    if (sessionId) {
      const session = await sessionManager.validate(sessionId);
      if (!session) {
        throw new UnauthorizedError('Session expired');
      }

      const user = await prisma.user.findUnique({
        where: { id: session.userId, tenant_id: session.tenantId },
        include: { tenant: { select: { name: true, plan: true } } },
      });
      if (!user) {
        throw new UnauthorizedError('User not found');
      }

      if (!allowsSession(route, user.role)) {
        throw new ForbiddenError('Insufficient workspace permissions');
      }
      request.tenantId = session.tenantId;
      request.tenantPlan = user.tenant.plan;
      request.userId = user.id;
      request.userRole = user.role;

      // CSRF check for state-changing requests
      if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method)) {
        const csrfHeader = request.headers['x-csrf-token'] as string | undefined;
        const csrfCookie = cookies['csrf_token'];
        if (!csrfHeader || !csrfCookie || csrfHeader !== csrfCookie) {
          throw new ForbiddenError('Invalid CSRF token');
        }
      }

      return;
    }

    throw new UnauthorizedError('Authentication required');
  });
}

export const authPlugin = fp(authPluginImpl, { name: 'auth-plugin' });
