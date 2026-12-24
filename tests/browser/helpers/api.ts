import { randomUUID } from 'node:crypto';
const API_URL = 'http://localhost:4000';

export async function createAgentViaAPI(apiKey: string, data: {
  name: string;
  description: string;
  owner_name: string;
  owner_role: string;
  team: string;
  authority_model: string;
  identity_mode: string;
  delegation_model: string;
  autonomy_tier?: string;
}) {
  const res = await fetch(`${API_URL}/api/v1/agents`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ...data, created_by: 'e2e-test' }),
  });
  if (!res.ok) throw new Error(`Create agent failed: ${res.status} ${await res.text()}`);
  return res.json();
}

export async function createPolicyViaAPI(apiKey: string, data: {
  agent_id: string;
  policy_name: string;
  operation: string;
  target_integration: string;
  resource_scope: string;
  data_classification: string;
  policy_effect: string;
  rationale: string;
  priority?: number;
}) {
  const res = await fetch(`${API_URL}/api/v1/policies`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ...data, modified_by: 'e2e-test' }),
  });
  if (!res.ok) throw new Error(`Create policy failed: ${res.status} ${await res.text()}`);
  return res.json();
}

export async function evaluateViaAPI(apiKey: string, data: {
  agent_id: string;
  operation: string;
  target_integration: string;
  resource_scope: string;
  data_classification: string;
  context?: Record<string, unknown>;
}) {
  const res = await fetch(`${API_URL}/api/v1/evaluate`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw new Error(`Evaluate failed: ${res.status} ${await res.text()}`);
  return res.json();
}

export async function listAgentsViaAPI(apiKey: string, search?: string) {
  const url = new URL(`${API_URL}/api/v1/agents`);
  if (search) url.searchParams.set('search', search);
  const res = await fetch(url.toString(), {
    headers: { 'Authorization': `Bearer ${apiKey}` },
  });
  if (!res.ok) throw new Error(`List agents failed: ${res.status}`);
  return res.json();
}

export async function getDevApiKey(): Promise<string> {
  const fs = await import('fs');
  const path = await import('path');
  const envPath = path.resolve(process.cwd(), 'deployment/.env.development');
  const env = fs.readFileSync(envPath, 'utf-8');
  const match = env.match(/AGENT_IDENTITY_API_KEY=(.+)/);
  if (!match) throw new Error('Dev API key not found');
  return match[1].trim();
}

// Browser approval scenarios need a real, distinct owner and reviewer in the
// disposable database. Never use the developer's database as a fallback.
async function connectFixtureDb() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Missing isolated test database');
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.pathname !== '/agent_identity_test' || url.search || url.hash) {
    throw new Error('Expected local agent_identity_test database');
  }
  const { Client } = await import('pg');
  const db = new Client({ connectionString });
  await db.connect();
  return db;
}

export async function provisionReviewFixture(agentId: string) {
  const db = await connectFixtureDb();
  try {
    await db.query('BEGIN');
    const agent = await db.query('SELECT tenant_id, owner_name FROM "Agent" WHERE id = $1', [agentId]);
    const { tenant_id, owner_name } = agent.rows[0];
    const owner = randomUUID();
    await db.query(`INSERT INTO "User"
      (id, tenant_id, name, email, role, person_id, identity_verified_at, identity_verified_by, updated_at)
      VALUES ($1, $2, $3, $4, 'viewer', $5, now(), 'browser-fixture', now())`,
      [owner, tenant_id, owner_name, owner + '@test.invalid', randomUUID()]);
    await db.query(`UPDATE "User" SET person_id = gen_random_uuid()::text,
      identity_verified_at = now(), identity_verified_by = 'browser-fixture'
      WHERE tenant_id = $1 AND role = 'admin' AND person_id IS NULL`, [tenant_id]);
    await db.query('UPDATE "Agent" SET owner_user_id = $1, registrant_user_id = $1 WHERE id = $2 AND tenant_id = $3',
      [owner, agentId, tenant_id]);
    await db.query('UPDATE "PolicyRule" SET author_user_id = $1 WHERE agent_id = $2 AND tenant_id = $3',
      [owner, agentId, tenant_id]);
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    await db.end();
  }
}

// Start with the seeded workspace, then replace the admin cookies with an
// independent member's normal email login. Keep fixture credentials in memory.
export async function withWorkspaceRole(
  page: import('@playwright/test').Page,
  role: 'viewer' | 'reviewer',
  use: (page: import('@playwright/test').Page) => Promise<void>,
) {
  const { hash } = await import('bcrypt');
  const me = API_URL + '/api/v1/auth/me';
  const admin = await page.request.get(me, { maxRedirects: 0 });
  if (admin.status() !== 200) throw new Error('Missing seeded browser session');
  const { data } = await admin.json();
  if (data.role !== 'admin' || !data.tenant_id) throw new Error('Expected seeded workspace admin');
  await page.context().clearCookies();

  const id = randomUUID();
  const email = id + '@test.invalid';
  const password = randomUUID();
  const digest = await hash(password, 12);
  const db = await connectFixtureDb();
  try {
    await db.query(`INSERT INTO "User"
      (id, tenant_id, name, email, role, auth_provider, password_hash, person_id, identity_verified_at, identity_verified_by, updated_at)
      VALUES ($1, $2, $3, $4, $5, 'email', $6, $7, now(), 'browser-fixture', now())`,
      [id, data.tenant_id, 'Browser ' + role, email, role, digest, randomUUID()]);
    const login = await page.request.post(API_URL + '/api/v1/auth/login/email', {
      data: { email, password }, maxRedirects: 0,
    });
    if (login.status() !== 200) throw new Error('Browser role login failed');
    const current = await page.request.get(me, { maxRedirects: 0 });
    if (current.status() !== 200) throw new Error('Missing authenticated role session');
    const { data: user } = await current.json();
    if (user.id !== id || user.tenant_id !== data.tenant_id || user.role !== role) {
      throw new Error('Unexpected browser member identity');
    }
    await use(page);
  } finally {
    try {
      await db.query('DELETE FROM "Session" WHERE user_id = $1 AND tenant_id = $2', [id, data.tenant_id]);
      await db.query('DELETE FROM "User" WHERE id = $1 AND tenant_id = $2', [id, data.tenant_id]);
    } finally {
      await db.end();
    }
  }
}
