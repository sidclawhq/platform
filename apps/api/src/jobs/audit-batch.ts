import { prisma } from '../db/client.js';
import { WebhookService } from '../services/webhook-service.js';

// The cursor is stored so that restarts, and hosts without a long-lived process,
// neither skip events nor send them twice.
const CURSOR = 'audit_batch_cursor';

async function saveCursor(at: Date): Promise<void> {
  await prisma.backgroundJob.upsert({
    where: { type: CURSOR },
    create: { type: CURSOR, status: 'idle', last_run_at: at },
    update: { last_run_at: at },
  });
}

export async function auditBatch(): Promise<void> {
  const webhookService = new WebhookService(prisma);
  const now = new Date();
  const saved = await prisma.backgroundJob.findUnique({ where: { type: CURSOR } });
  if (!saved?.last_run_at) {
    await saveCursor(now); // first run: start here instead of sending all history
    return;
  }
  const cutoff = saved.last_run_at;

  // Find all audit events created since last batch
  const events = await prisma.auditEvent.findMany({
    where: {
      timestamp: { gt: cutoff, lte: now },
      deleted_at: null,
    },
    orderBy: { timestamp: 'asc' },
    select: {
      id: true,
      tenant_id: true,
      trace_id: true,
      agent_id: true,
      event_type: true,
      actor_type: true,
      actor_name: true,
      description: true,
      status: true,
      timestamp: true,
      policy_version: true,
      integrity_hash: true,
    },
    take: 10000,
  });

  if (events.length === 0) {
    await saveCursor(now);
    return;
  }

  // Group events by tenant_id for dispatching
  const byTenant = new Map<string, typeof events>();
  for (const event of events) {
    const existing = byTenant.get(event.tenant_id) ?? [];
    existing.push(event);
    byTenant.set(event.tenant_id, existing);
  }

  for (const [tenantId, tenantEvents] of byTenant) {
    const payload = tenantEvents.map(e => ({
      event_id: e.id,
      trace_id: e.trace_id,
      agent_id: e.agent_id,
      event_type: e.event_type,
      actor_type: e.actor_type,
      actor_name: e.actor_name,
      description: e.description,
      status: e.status,
      timestamp: e.timestamp.toISOString(),
      policy_version: e.policy_version,
      integrity_hash: e.integrity_hash,
    }));

    await webhookService.dispatch(tenantId, 'audit.batch', {
      events: payload,
      batch_start: cutoff.toISOString(),
      batch_end: now.toISOString(),
      count: payload.length,
    });
  }

  // A full page may have left events behind; continue from the last one sent.
  await saveCursor(events.length === 10000 ? events[events.length - 1]!.timestamp : now);
}
