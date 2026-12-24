import { FastifyInstance } from 'fastify';
import { createHmac, timingSafeEqual } from 'crypto';
import { prisma } from '../../db/client.js';

export async function slackRoutes(app: FastifyInstance) {
  // Register content type parser for Slack's x-www-form-urlencoded payloads
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_req, body, done) => {
      // Store raw body for signature verification, pass parsed string
      (_req as unknown as Record<string, unknown>).rawBody = body;
      done(null, body);
    },
  );

  /**
   * POST /api/v1/integrations/slack/actions
   * Receives Slack interactive message callbacks (button clicks).
   * Slack sends application/x-www-form-urlencoded with a "payload" JSON field.
   * Verified via Slack signing secret — no SidClaw auth.
   */
  app.post('/integrations/slack/actions', async (request, reply) => {
    const rawBody = (request as unknown as Record<string, unknown>).rawBody as string | undefined;
    const timestamp = request.headers['x-slack-request-timestamp'] as string | undefined;
    const slackSignature = request.headers['x-slack-signature'] as string | undefined;

    // Prevent replay attacks (reject if timestamp > 5 min old)
    if (timestamp && Math.abs(Date.now() / 1000 - parseInt(timestamp)) > 300) {
      return reply.status(403).send({ error: 'Request too old' });
    }

    // Parse the payload from form-encoded body
    const bodyStr = typeof request.body === 'string' ? request.body : '';
    const params = new URLSearchParams(bodyStr);
    const payloadStr = params.get('payload');

    if (!payloadStr) {
      return reply.status(400).send({ error: 'Missing payload' });
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(payloadStr);
    } catch {
      return reply.status(400).send({ error: 'Invalid payload JSON' });
    }

    const actions = payload.actions as Array<{ action_id: string; value: string }> | undefined;
    const action = actions?.[0];
    if (!action) {
      return reply.status(400).send({ error: 'No action found' });
    }

    const approvalId = action.value;
    const actionType = action.action_id;

    // Skip view_dashboard — it's a link, no processing needed
    if (actionType === 'view_dashboard') {
      return reply.send({ ok: true });
    }

    // Look up the approval to find the tenant
    const approval = await prisma.approvalRequest.findUnique({
      where: { id: approvalId },
      include: { agent: true },
    });

    if (!approval) {
      return reply.status(404).send({ error: 'Approval not found' });
    }

    // Verify Slack signature with the tenant's signing secret
    const tenant = await prisma.tenant.findUnique({ where: { id: approval.tenant_id } });
    const integrationSettings = (tenant?.settings as Record<string, unknown> | null)?.integrations as Record<string, unknown> | undefined;
    const slackConfig = integrationSettings?.slack as Record<string, unknown> | undefined;
    const secret = slackConfig?.signing_secret as string | undefined;

    if (secret) {
      // If signing secret is configured, ALL Slack headers are required
      if (!rawBody || !timestamp || !slackSignature) {
        return reply.status(403).send({ error: 'Missing Slack signature headers' });
      }
      const sigBasestring = `v0:${timestamp}:${rawBody}`;
      const mySignature = 'v0=' + createHmac('sha256', secret).update(sigBasestring).digest('hex');
      try {
        if (!timingSafeEqual(Buffer.from(mySignature), Buffer.from(slackSignature))) {
          return reply.status(403).send({ error: 'Invalid signature' });
        }
      } catch {
        return reply.status(403).send({ error: 'Invalid signature' });
      }
    } else {
      // Fail-closed: reject requests if signing secret is not configured
      return reply.status(403).send({ error: 'Slack signing secret not configured — cannot verify request authenticity' });
    }

    // Process the approval action
    const user = payload.user as Record<string, string> | undefined;
    const slackUser = user?.name ?? user?.real_name ?? 'Slack User';
    return reply.status(403).send({ error: 'Review in the signed-in SidClaw dashboard' });
  });
}
