// One-release, opt-in deployment gate. Run after the function build, never on startup.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const migration = '20261222000000_independent_review';
const selected = process.env.SIDCLAW_RELEASE_MIGRATION;
const sha = value => createHash('sha256').update(value).digest('hex');
const root = fileURLToPath(new URL('../', import.meta.url));
const local = process.env.NODE_ENV === 'test' && !process.env.VERCEL;
const phase = name => console.log('SidClaw migration stage', name);
function requireCondition(ok, name) {
  if (!ok) throw new Error(name);
}
async function deploy() {
  requireCondition(selected === migration, 'release');
  if (!local) {
    requireCondition(process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'production', 'environment');
    requireCondition(sha(process.env.VERCEL_PROJECT_ID ?? '') ===
      '424d1ced541ad360a97cb5124a83f69193d2052a60c43f69f5f01956320ee822', 'project');
  }
  phase('project-verified');
  const url = new URL(process.env.DATABASE_URL);
  requireCondition(['postgres:', 'postgresql:'].includes(url.protocol), 'protocol');
  if (local) {
    requireCondition(url.hostname === '127.0.0.1' && url.pathname === '/agent_identity_test' &&
      !url.search && url.port === '55488', 'local-target');
  } else {
    requireCondition(/^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/.test(url.hostname) &&
      !!url.username && !!url.password && url.pathname.length > 1 &&
      (!url.port || url.port === '5432') && ['require','verify-full'].includes(url.searchParams.get('sslmode')), 'target');
    // Use the same Neon endpoint, database and role without the transaction pooler.
    url.hostname = url.hostname.replace('-pooler.', '.');
    for (const key of url.searchParams.keys()) {
      requireCondition(['sslmode','channel_binding','connect_timeout','connection_limit','pgbouncer','schema'].includes(key), 'parameters');
    }
    requireCondition((url.searchParams.get('schema') ?? 'public') === 'public', 'schema');
    for (const key of ['connection_limit','pgbouncer','schema']) url.searchParams.delete(key);
    url.searchParams.set('sslmode', 'verify-full');
  }
  phase('endpoint-verified');
  const files = readdirSync(root+'prisma/migrations',{withFileTypes:true})
    .filter(entry => entry.isDirectory()).map(entry=>entry.name).sort();
  requireCondition(files.length === 14 && files.at(-1) === migration, 'manifest');
  const client = new pg.Client({connectionString:url.href,connectionTimeoutMillis:15000,statement_timeout:20000});
  client.on('error', () => { process.exitCode = 1; });
  await client.connect();
  try {
    const history = async () => {
      const {rows} = await client.query('SELECT migration_name, checksum, finished_at FROM public._prisma_migrations WHERE rolled_back_at IS NULL ORDER BY migration_name');
      requireCondition([13,14].includes(rows.length),'history-size');
      for (const [i,row] of rows.entries()) {
        requireCondition(row.finished_at && row.migration_name === files[i], 'history-state');
        requireCondition(row.checksum === sha(readFileSync(root+'prisma/migrations/'+files[i]+'/migration.sql')), 'checksum');
      }
      return rows.length;
    };
    const count = await history();
    phase('history-verified');
    if (count === 13) {
      const pkg = createRequire(import.meta.url).resolve('prisma/package.json');
      const run = path.resolve(path.dirname(pkg), JSON.parse(readFileSync(pkg, 'utf8')).bin.prisma);
      const migrationURL = new URL(url);
      if (!local) {
        migrationURL.searchParams.set('sslmode','require');
        migrationURL.searchParams.set('sslaccept','strict');
      }
      const env = { PATH:process.env.PATH, HOME:process.env.HOME, NODE_ENV:process.env.NODE_ENV,
        TMPDIR:process.env.TMPDIR, DATABASE_URL:migrationURL.href, CHECKPOINT_DISABLE:'1', PRISMA_HIDE_UPDATE_MESSAGE:'1', DOTENV_CONFIG_PATH:'/dev/null' };
      execFileSync(process.execPath,[run,'migrate','deploy'],{cwd:root,env,stdio:'pipe',timeout:120000});
    }
    requireCondition(await history() === 14,'migration-result');
    phase('schema-current');
    const results = await client.query(readFileSync(root+'scripts/review-readiness.sql','utf8'));
    const data = results.find(r=>r.command==='SELECT').rows;
    const total = key=>data.reduce((n,row)=>n+Number(row[key]),0);
    const oidc = await client.query("SELECT count(*) FROM public.\"User\" WHERE auth_provider='oidc'");
    console.log('SidClaw release counts',JSON.stringify({workspaces:data.length,
      oidc:Number(oidc.rows[0].count),rules:total('review_rules'),unlinked:total('missing_identity'),
      noReviewer:total('no_reviewer'),pending:total('pending'),reevaluate:total('needs_reevaluation'),
      unresolved:total('legacy_unresolved'),claimed:total('claimed_unresolved')}));
    phase('readiness-complete');
  } finally {
    await client.end();
  }
}

if (selected) {
  try { await deploy(); }
  catch (err) {
    const permitted = ['release','environment','project','protocol','local-target','target','parameters','schema',
      'manifest','history-size','history-state','checksum','migration-result'];
    const reason = permitted.includes(err.message) ? err.message : 'operation';
    console.error('SidClaw migration halted',reason);
    process.exitCode = 1;
  }
}
