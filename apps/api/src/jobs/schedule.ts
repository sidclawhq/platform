import { randomUUID } from 'node:crypto';
import { prisma } from '../db/client.js';
import { logger } from '../logger.js';
import type { JobDefinition } from './runner.js';
import { expireApprovals } from './expire-approvals.js';
import { cleanupTraces } from './trace-cleanup.js';
import { processWebhookDeliveries } from './webhook-delivery.js';
import { cleanupSessions } from './session-cleanup.js';
import { auditBatch } from './audit-batch.js';
import { detectDrift } from './drift-detection.js';

export const JOBS: JobDefinition[] = [
  { type: 'expire_approvals', intervalMs: 60_000, handler: expireApprovals },
  { type: 'trace_cleanup', intervalMs: 3_600_000, handler: cleanupTraces },
  { type: 'session_cleanup', intervalMs: 3_600_000, handler: cleanupSessions },
  { type: 'audit_batch', intervalMs: 60_000, handler: auditBatch },
  { type: 'drift_detection', intervalMs: 3_600_000, handler: detectDrift },
  // Last, so that webhooks queued by the jobs above go out in the same pass.
  { type: 'webhook_delivery', intervalMs: 10_000, handler: processWebhookDeliveries },
];

/** Claims a job if its interval has passed. The conditional update lets only one instance win. */
async function claim(job: JobDefinition, force: boolean): Promise<boolean> {
  const now = new Date();
  await prisma.backgroundJob.createMany({
    data: [{ id: randomUUID(), type: job.type, status: 'idle' }],
    skipDuplicates: true,
  });
  const { count } = await prisma.backgroundJob.updateMany({
    where: {
      type: job.type,
      ...(force
        ? {}
        : { OR: [{ last_run_at: null }, { last_run_at: { lte: new Date(now.getTime() - job.intervalMs) } }] }),
    },
    data: { last_run_at: now },
  });
  return count === 1;
}

/**
 * Runs every job that is due. Serverless hosting has no timers, so this is
 * called after authenticated requests and by the daily cron (with force).
 */
export async function runDueJobs({ force = false } = {}): Promise<{ ran: string[]; failed: string[] }> {
  const ran: string[] = [];
  const failed: string[] = [];
  for (const job of JOBS) {
    try {
      if (!(await claim(job, force))) continue;
      await job.handler();
      await prisma.backgroundJob.update({ where: { type: job.type }, data: { status: 'idle', error: null } });
      ran.push(job.type);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error({ job: job.type, error: message }, 'Job failed');
      failed.push(job.type);
      await prisma.backgroundJob
        .updateMany({ where: { type: job.type }, data: { status: 'failed', error: message } })
        .catch(() => {});
    }
  }
  return { ran, failed };
}
