// Builds the API as one Vercel Function, using Vercel's Build Output API.
// Run from apps/api: node scripts/build-vercel.mjs
import { build } from 'esbuild';
import { nodeFileTrace } from '@vercel/nft';
import { cp, mkdir, rm, writeFile, lstat, readlink, symlink } from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = path.resolve('../..');
const out = path.resolve('.vercel/output');
const func = path.join(out, 'functions/index.func');
const entry = path.resolve('dist-vercel/index.mjs');

await rm(out, { recursive: true, force: true });
await rm('dist-vercel', { recursive: true, force: true });

// Bundle our own code and the TypeScript-only shared package. npm packages and
// the generated Prisma client stay as files, because they load assets at runtime.
await build({
  entryPoints: ['src/vercel.ts'],
  outfile: entry,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: 'linked',
  plugins: [{
    name: 'externals',
    setup(b) {
      b.onResolve({ filter: /generated\/prisma\/index\.js$/ }, () => ({ path: '../src/generated/prisma/index.js', external: true }));
      b.onResolve({ filter: /^[^./]/ }, (args) =>
        args.kind === 'entry-point' || args.path.startsWith('@sidclaw/shared') ? undefined : { path: args.path, external: true });
    },
  }],
});

const { fileList, warnings } = await nodeFileTrace([entry], { base: root });
const missing = [...warnings].filter((w) => /Cannot find module/.test(w.message) && !/pg-native|pino-pretty/.test(w.message));
if (missing.length) console.warn(missing.map((w) => w.message.split('\n')[0]).join('\n'));

const files = new Set(fileList);
for (const rel of files) {
  const from = path.join(root, rel);
  const to = path.join(func, rel);
  await mkdir(path.dirname(to), { recursive: true });
  if ((await lstat(from)).isSymbolicLink()) await symlink(await readlink(from), to);
  else await cp(from, to);
}
// Assets that tracing can't see: the Prisma query compiler and the API docs page.
await cp('src/generated/prisma', path.join(func, 'apps/api/src/generated/prisma'), { recursive: true });
await cp(path.join(root, 'node_modules/@fastify/swagger-ui/static'), path.join(func, 'node_modules/@fastify/swagger-ui/static'), { recursive: true });

// Vercel's Node runtime can't require() an ES module, and these CommonJS packages
// do. Inlining their dependencies removes the problem.
for (const file of ['node_modules/@fastify/static/index.js']) {
  await build({
    entryPoints: [path.join(root, file)],
    outfile: path.join(func, file),
    allowOverwrite: true,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
  });
}

await writeFile(path.join(func, '.vc-config.json'), JSON.stringify({
  runtime: 'nodejs22.x',
  handler: path.relative(root, entry),
  launcherType: 'Nodejs',
  shouldAddHelpers: false, // Fastify reads the raw request itself
  supportsResponseStreaming: true,
  regions: ['fra1'], // next to the database
  maxDuration: 60,
  // Public addresses only. Secrets belong in the Vercel project's settings.
  environment: {
    PUBLIC_API_URL: 'https://api.sidclaw.com',
    DASHBOARD_URL: 'https://app.sidclaw.com',
    ALLOWED_ORIGINS: 'https://app.sidclaw.com',
    GITHUB_REDIRECT_URI: 'https://api.sidclaw.com/api/v1/auth/callback/github',
    GOOGLE_REDIRECT_URI: 'https://api.sidclaw.com/api/v1/auth/callback/google',
  },
}, null, 2));
await writeFile(path.join(out, 'config.json'), JSON.stringify({
  version: 3,
  routes: [{ src: '/.*', dest: '/index' }],
  crons: [{ path: '/internal/cron', schedule: '0 3 * * *' }],
}, null, 2));
// Start the function once under the same restriction, so that a broken build
// fails here and is never published.
const smokeTest = `
  import http from 'node:http';
  const { default: handler } = await import(process.env.ENTRY);
  const server = http.createServer((req, res) => handler(req, res).catch((e) => { console.error(e); process.exit(1); }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  for (const url of ['/health/live', '/docs/static/swagger-ui.css']) {
    const res = await fetch('http://127.0.0.1:' + server.address().port + url);
    if (res.status !== 200) { console.error(url, res.status, await res.text()); process.exit(1); }
  }
  process.exit(0);
`;
execFileSync(process.execPath, ['--no-experimental-require-module', '--input-type=module', '-e', smokeTest], {
  cwd: func,
  stdio: ['ignore', 'ignore', 'inherit'],
  timeout: 60_000,
  env: {
    PATH: process.env.PATH,
    ENTRY: pathToFileURL(path.join(func, path.relative(root, entry))).href,
    NODE_ENV: 'production',
    VERCEL: '1',
    DATABASE_URL: 'postgresql://smoke:test@127.0.0.1:1/none',
    SESSION_SECRET: 'x'.repeat(32),
    PUBLIC_API_URL: 'https://example.com',
  },
});

console.log(`Function built and started with ${files.size} files.`);
