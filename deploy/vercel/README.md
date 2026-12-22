# Hosting SidClaw on Vercel and Neon

Seven Vercel projects deploy from this repository. Each has its root directory
set to one app, and reads its settings from that app's `vercel.json`.

| Vercel project | Root directory | Domain |
| --- | --- | --- |
| sidclaw-api | `apps/api` | api.sidclaw.com |
| sidclaw-dashboard | `apps/dashboard` | app.sidclaw.com |
| sidclaw-landing | `apps/landing` | sidclaw.com |
| sidclaw-docs | `apps/docs` | docs.sidclaw.com |
| sidclaw-demo | `apps/demo` | demo.sidclaw.com |
| sidclaw-demo-devops | `apps/demo-devops` | demo-devops.sidclaw.com |
| sidclaw-demo-health | `apps/demo-healthcare` | demo-health.sidclaw.com |

## How the API differs from the Docker version

- `src/vercel.ts` is the entry point instead of `src/server.ts`.
- No timers. Jobs that are due run after signed-in requests, at most every 30
  seconds, and all jobs run daily through `/internal/cron` (needs `CRON_SECRET`).
- Webhooks are sent as soon as the event happens. Retries go out with the jobs.
- Rate limits count per instance unless `REDIS_URL` is set.
- Billing stays off while the `STRIPE_*` variables are unset.

## Database changes

Migrations don't run on deploy. Before deploying a new migration, run this with
Neon's direct (not pooled) connection string:

    cd apps/api && DATABASE_URL=... npx prisma migrate deploy

## Demos

The demos call the API at api.sidclaw.com. In Cloudflare, that record must be
"DNS only" (grey cloud). With the proxy on, Cloudflare's bot check can block one
server calling another, which is how demo.sidclaw.com broke in December 2026.
The demos' key,
`DEMO_ADMIN_API_KEY`, stays on the server.
