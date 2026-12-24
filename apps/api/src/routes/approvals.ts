import { FastifyInstance } from 'fastify';
import type { PrismaClient } from '../generated/prisma/index.js';
import { ApprovalDecisionSchema } from '@sidclaw/shared';
import { z } from 'zod';
import { NotFoundError, ForbiddenError } from '../errors.js';
import { ApprovalService } from '../services/approval-service.js';
import { WebhookService } from '../services/webhook-service.js';
import { requireRole } from '../middleware/require-role.js';

export async function approvalRoutes(app: FastifyInstance) {
  // GET /api/v1/approvals/:id/status — poll approval status (P1.3)
  app.get('/approvals/:id/status', async (request, reply) => {
    const { id } = request.params as { id: string };

    const approval = await (request.tenantPrisma! as unknown as PrismaClient).approvalRequest.findFirst({
      where: { id },
      select: {
        id: true,
        trace_id: true,
        claimed_at: true,
        independence_version: true,
        expires_at: true,
        status: true,
        decided_at: true,
        approver_name: true,
        decision_note: true,
      },
    });

    if (!approval) throw new NotFoundError('ApprovalRequest', id);

    const { independence_version, claimed_at, expires_at, ...publicFields } = approval;
    const expired = !expires_at || expires_at <= new Date() || independence_version !== 1;
    const status = approval.status === 'approved'
      ? (expired || claimed_at ? 'expired' : 'ready_to_claim')
      : approval.status === 'pending' && expired ? 'expired' : approval.status;
    return reply.header('Cache-Control', 'private, no-store').send({ ...publicFields, status });
  });

  app.post('/approvals/:id/claim', async (request, reply) => {
    const { id } = request.params as { id: string };
    const { agent_id, trace_id } = z.object({ agent_id: z.string().min(1), trace_id: z.string().min(1) }).strict().parse(request.body);
    const service = new ApprovalService(request.tenantPrisma! as unknown as PrismaClient);
    const result = await service.claim(id, {
      tenantId: request.tenantId!, userId: request.userId, apiKeyId: request.apiKeyId,
    }, agent_id, trace_id);
    return reply.header('Cache-Control', 'private, no-store').send(result);
  });

  // GET /api/v1/approvals/count — lightweight pending count (P2.3c)
  app.get('/approvals/count', async (request, reply) => {
    const query = request.query as { status?: string };

    const approvalService = new ApprovalService(request.tenantPrisma! as unknown as PrismaClient);
    const result = await approvalService.count({
      status: query.status,
    });

    return reply.status(200).send(result);
  });

  // GET /api/v1/approvals — list approvals with filters and pagination (P1.4)
  app.get('/approvals', async (request, reply) => {
    const query = request.query as {
      status?: string;
      agent_id?: string;
      limit?: string;
      offset?: string;
    };

    const approvalService = new ApprovalService(request.tenantPrisma! as unknown as PrismaClient);
    const result = await approvalService.list({
      status: query.status,
      agent_id: query.agent_id,
      limit: query.limit ? parseInt(query.limit, 10) : undefined,
      offset: query.offset ? parseInt(query.offset, 10) : undefined,
    });

    return reply.status(200).send(result);
  });

  // GET /api/v1/approvals/:id — approval detail with context (P1.4)
  app.get('/approvals/:id', async (request, reply) => {
    const { id } = request.params as { id: string };

    const approvalService = new ApprovalService(request.tenantPrisma! as unknown as PrismaClient);
    const result = await approvalService.getApprovalWithContext(id);

    return reply.status(200).send(result);
  });

  // POST /api/v1/approvals/:id/approve — approve request (reviewer, admin)
  app.post('/approvals/:id/approve', { preHandler: [requireRole('reviewer', 'admin')] }, async (request, reply) => {
    const tenantId = request.tenantId!;
    const { id } = request.params as { id: string };
    if (!request.userId || request.apiKeyId) throw new ForbiddenError('Sign in to review this request');
    const { decision_note } = ApprovalDecisionSchema.parse(request.body ?? {});
    const body = { tenantId, userId: request.userId, decision_note };

    const approvalService = new ApprovalService(request.tenantPrisma! as unknown as PrismaClient);
    const result = await approvalService.approve(id, body);

    // Webhook dispatch — AFTER transaction commits
    const webhookService = new WebhookService(request.tenantPrisma! as unknown as PrismaClient);
    webhookService.dispatch(tenantId, 'approval.approved', {
      approval_request: {
        id: result.id,
        trace_id: result.trace_id,
        agent_name: result.agent.name,
        operation: result.requested_operation,
        approver_name: result.approver_name,
        decision_note: result.decision_note,
      },
    }).catch(() => {});

    return reply.status(200).send(result);
  });

  // POST /api/v1/approvals/:id/deny — deny request (reviewer, admin)
  app.post('/approvals/:id/deny', { preHandler: [requireRole('reviewer', 'admin')] }, async (request, reply) => {
    const tenantId = request.tenantId!;
    const { id } = request.params as { id: string };
    if (!request.userId || request.apiKeyId) throw new ForbiddenError('Sign in to review this request');
    const { decision_note } = ApprovalDecisionSchema.parse(request.body ?? {});
    const body = { tenantId, userId: request.userId, decision_note };

    const approvalService = new ApprovalService(request.tenantPrisma! as unknown as PrismaClient);
    const result = await approvalService.deny(id, body);

    // Webhook dispatch — AFTER transaction commits
    const webhookService = new WebhookService(request.tenantPrisma! as unknown as PrismaClient);
    webhookService.dispatch(tenantId, 'approval.denied', {
      approval_request: {
        id: result.id,
        trace_id: result.trace_id,
        agent_name: result.agent.name,
        operation: result.requested_operation,
        approver_name: result.approver_name,
        decision_note: result.decision_note,
      },
    }).catch(() => {});

    return reply.status(200).send(result);
  });
}
