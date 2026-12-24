import { FastifyInstance } from 'fastify';
import { createHmac, timingSafeEqual } from 'crypto';
import { prisma } from '../../db/client.js';

interface TeamsActivity {
  type: string;
  value?: {
    action?: string;
    approval_id?: string;
  };
  from?: {
    id?: string;
    name?: string;
  };
  serviceUrl?: string;
  conversation?: {
    id?: string;
  };
  replyToId?: string;
}

export async function teamsRoutes(app: FastifyInstance) {
  /**
   * POST /api/v1/integrations/teams/callback
   * Receives Bot Framework Activity messages when a user clicks Approve/Deny
   * in a Teams Adaptive Card.
   *
   * Security: validated via HMAC shared secret (bot_secret).
   * Full JWT validation of Bot Framework tokens is a v2 enhancement.
   */
  app.post('/integrations/teams/callback', async (request, reply) => {
    const activity = request.body as TeamsActivity;

    // Only handle invoke/message activities with submit data
    if (!activity.value?.action || !activity.value?.approval_id) {
      return reply.status(200).send({ ok: true });
    }

    const { action, approval_id: approvalId } = activity.value;
    const teamsUser = activity.from?.name ?? 'Teams User';

    if (!['approve', 'deny'].includes(action)) {
      return reply.status(200).send({ ok: true });
    }

    // Look up the approval to find the tenant
    const approval = await prisma.approvalRequest.findUnique({
      where: { id: approvalId },
      include: { agent: true },
    });

    if (!approval) {
      return reply.status(404).send({ error: 'Approval not found' });
    }

    // Load tenant config for validation and message update
    const tenant = await prisma.tenant.findUnique({ where: { id: approval.tenant_id } });
    const integrations = (tenant?.settings as Record<string, unknown> | null)?.integrations as Record<string, unknown> | undefined;
    const teamsConfig = integrations?.teams as Record<string, unknown> | undefined;
    const botSecret = teamsConfig?.bot_secret as string | undefined;

    // Validate HMAC signature — fail-closed if not configured
    if (!botSecret) {
      return reply.status(403).send({ error: 'Teams bot secret not configured — cannot verify request authenticity' });
    }

    const signature = request.headers['x-teams-signature'] as string | undefined;
    const timestamp = request.headers['x-teams-timestamp'] as string | undefined;

    if (!signature || !timestamp) {
      return reply.status(403).send({ error: 'Missing signature headers' });
    }

    // Reject requests older than 5 minutes (replay prevention)
    if (Math.abs(Date.now() / 1000 - parseInt(timestamp)) > 300) {
      return reply.status(403).send({ error: 'Request too old' });
    }

    const rawBody = JSON.stringify(request.body);
    const sigBasestring = `${timestamp}:${rawBody}`;
    const expectedSig = createHmac('sha256', botSecret).update(sigBasestring).digest('hex');

    try {
      if (!timingSafeEqual(Buffer.from(expectedSig), Buffer.from(signature))) {
        return reply.status(403).send({ error: 'Invalid signature' });
      }
    } catch {
      return reply.status(403).send({ error: 'Invalid signature' });
    }

    // Process the approval action
    return reply.status(403).send({ error: 'Review in the signed-in SidClaw dashboard' });
  });
}
