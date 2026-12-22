import { prisma } from '../db/client.js';
import { WebhookService, WEBHOOK_LEASE_MS } from '../services/webhook-service.js';

export async function processWebhookDeliveries(): Promise<void> {
  const webhookService = new WebhookService(prisma);

  // Claim deliveries by leasing them for two minutes, in one statement. A second
  // worker then skips them, and a crashed worker's deliveries come up again.
  const now = new Date();
  const lease = new Date(now.getTime() + WEBHOOK_LEASE_MS);
  const claimed = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "WebhookDelivery"
    SET status = 'retrying', next_retry_at = ${lease}
    WHERE id IN (
      SELECT id FROM "WebhookDelivery"
      WHERE status = 'pending' OR (status = 'retrying' AND next_retry_at < ${now})
      LIMIT 30
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  `;
  const allIds = claimed.map(d => d.id);
  if (allIds.length === 0) return;

  // Deliver in parallel
  await Promise.allSettled(allIds.map(id => webhookService.deliver(id)));
}
