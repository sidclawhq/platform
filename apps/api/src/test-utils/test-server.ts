import Fastify, { FastifyInstance } from 'fastify';
import { PrismaClient } from '../generated/prisma/index.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { execSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { registerPlugins } from '../server-plugins.js';

const connectionString =
  process.env['DATABASE_URL'] ??
  'postgresql://agent_identity:agent_identity@localhost:5433/agent_identity_test';

let prisma: PrismaClient;
let app: FastifyInstance;

/**
 * Creates a test Fastify instance with a clean test database.
 * Call in beforeAll(). Returns the app and prisma client.
 */
export async function createTestServer(): Promise<{
  app: FastifyInstance;
  prisma: PrismaClient;
  registeredOperations: Set<string>;
}> {
  // Ensure test database is migrated
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: connectionString },
    stdio: 'pipe',
  });

  const adapter = new PrismaPg({ connectionString });
  prisma = new PrismaClient({ adapter, log: [] });

  // Build the Fastify app with the same config as production
  app = Fastify({ logger: false });
  const registeredOperations = new Set<string>();
  app.addHook('onRoute', ({ method, url }) => {
    // Only include application routes. Swagger UI and CORS register
    // framework routes outside the versioned API.
    if (url === '/docs' || url.startsWith('/docs/')) return;
    for (const verb of [method].flat()) {
      if (verb === 'OPTIONS' && url === '*') continue;
      registeredOperations.add(`${verb === 'HEAD' ? 'GET' : verb} ${url}`);
    }
  });
  await registerPlugins(app);
  await app.ready();

  return { app, prisma, registeredOperations };
}

/**
 * Cleans all data from the test database.
 * Call in beforeEach() or afterEach() for test isolation.
 */
export async function cleanDatabase(client: PrismaClient): Promise<void> {
  // Delete in reverse dependency order to respect foreign keys
  await client.webhookDelivery.deleteMany();
  await client.webhookEndpoint.deleteMany();
  await client.backgroundJob.deleteMany();
  await client.auditEvent.deleteMany();
  await client.approvalRequest.deleteMany();
  await client.auditTrace.deleteMany();
  // PolicyRuleVersion must be deleted before PolicyRule (FK constraint)
  await client.policyRuleVersion.deleteMany();
  await client.policyRule.deleteMany();
  await client.apiKey.deleteMany();
  await client.session.deleteMany();
  await client.agent.deleteMany();
  await client.passwordResetToken.deleteMany();
  await client.authThrottle.deleteMany();
  await client.user.deleteMany();
  await client.tenant.deleteMany();
}

/**
 * Seeds the test database with minimal data for testing.
 * Returns the created entities for use in assertions.
 */
export async function seedTestData(client: PrismaClient) {
  const tenant = await client.tenant.create({
    data: {
      id: 'test-tenant',
      name: 'Test Workspace',
      slug: 'test',
      plan: 'enterprise',
      settings: {
        default_approval_ttl_seconds: 86400,
        default_data_classification: 'internal',
        notification_email: null,
      },
      onboarding_state: {},
    },
  });

  const user = await client.user.create({
    data: {
      id: 'test-user',
      tenant_id: tenant.id,
      email: 'test@example.com',
      name: 'Test Admin',
      role: 'admin',
      auth_provider: 'email',
    },
  });

  const agent = await client.agent.create({
    data: {
      id: 'test-agent',
      tenant_id: tenant.id,
      name: 'Test Agent',
      description: 'Agent for integration tests',
      owner_name: 'Test Owner',
      owner_role: 'Test Role',
      team: 'Test Team',
      environment: 'test',
      authority_model: 'self',
      identity_mode: 'service_identity',
      delegation_model: 'self',
      autonomy_tier: 'low',
      lifecycle_state: 'active',
      authorized_integrations: [],
      created_by: 'test-setup',
    },
  });

  // Create an API key for authenticated requests
  const rawKey = 'ai_test_' + randomBytes(16).toString('hex');
  const keyHash = createHash('sha256').update(rawKey).digest('hex');

  const apiKey = await client.apiKey.create({
    data: {
      id: 'test-apikey',
      tenant_id: tenant.id,
      name: 'Test Key',
      key_prefix: rawKey.substring(0, 12),
      key_hash: keyHash,
      scopes: ['*'],
    },
  });

  return { tenant, user, agent, apiKey, rawApiKey: rawKey };
}

/**
 * Tears down the test server and database connection.
 * Call in afterAll().
 */
export async function destroyTestServer(): Promise<void> {
  if (app) await app.close();
  if (prisma) await prisma.$disconnect();
}

/** Explicit identity fixtures for approval tests only. No live identity service is involved. */
export function attestedIdentity(userId: string) {
  return {
    person_id: 'fixture-person-' + userId,
    identity_verified_by: 'fixture-directory',
    identity_verified_at: new Date(),
  };
}

type ReviewFixture = { user: { id: string }; agent: { id: string } };

export async function prepareReview(client: PrismaClient, data: ReviewFixture) {
  await client.user.update({
    where: { id: data.user.id },
    data: attestedIdentity(data.user.id),
  });
  await client.agent.update({
    where: { id: data.agent.id },
    data: {
      owner_user_id: data.user.id,
      registrant_user_id: data.user.id,
      owner_linked_by: 'fixture-directory',
      owner_linked_at: new Date(),
    },
  });
}

export async function sessionHeaders(client: PrismaClient, userId: string, tenantId: string) {
  const session = await client.session.create({
    data: { user_id: userId, tenant_id: tenantId, expires_at: new Date(Date.now() + 3600000) },
  });
  const csrf = randomBytes(32).toString('hex');
  return { cookie: `session=${session.id}; csrf_token=${csrf}`, 'x-csrf-token': csrf };
}

export async function reviewHeaders(client: PrismaClient, tenantId: string, name = 'Reviewer') {
  const id = randomBytes(16).toString('hex');
  await client.user.create({
    data: {
      id, tenant_id: tenantId, name, role: 'reviewer', auth_provider: 'email',
      email: `reviewer-${id}@example.test`,
      ...attestedIdentity(id),
    },
  });
  return sessionHeaders(client, id, tenantId);
}

export async function claimApproval(
  app: FastifyInstance, data: { agent: { id: string }; rawApiKey: string },
  approvalId: string, traceId: string,
) {
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1/approvals/${approvalId}/claim`,
    headers: { authorization: `Bearer ${data.rawApiKey}` },
    payload: { agent_id: data.agent.id, trace_id: traceId },
  });
  if (response.statusCode !== 200 || response.json().claimed !== true ||
      response.json().id !== approvalId || response.json().trace_id !== traceId) {
    throw new Error(`Expected a successful bound approval claim (HTTP ${response.statusCode})`);
  }
}
