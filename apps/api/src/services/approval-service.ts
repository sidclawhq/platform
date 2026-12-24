import { randomUUID } from 'crypto';
import { PrismaClient } from '../generated/prisma/index.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../errors.js';
import { IntegrityService } from './integrity-service.js';

import { lockRequest, reviewer, reviewMode, verifyIndependentReview, type ReviewActor, type ReviewMode } from './independent-review.js';

interface ApprovalDecision extends ReviewActor {
  decision_note?: string;
}

interface ApprovalWithContext {
  id: string;
  trace_id: string;
  agent_id: string;
  policy_rule_id: string;
  requested_operation: string;
  target_integration: string;
  resource_scope: string;
  data_classification: string;
  authority_model: string;
  delegated_from: string | null;
  policy_effect: string;
  flag_reason: string;
  status: string;
  requested_at: Date;
  decided_at: Date | null;
  approver_name: string | null;
  decision_note: string | null;
  separation_of_duties_check: string;
  risk_classification: string | null;
  context_snapshot: Record<string, unknown> | null;
  /** 'solo' while the workspace has one member, who may confirm actions alone. */
  review_mode: ReviewMode;

  agent: {
    id: string;
    name: string;
    owner_name: string;
    owner_role: string;
    team: string;
    authority_model: string;
    identity_mode: string;
    delegation_model: string;
    autonomy_tier: string;
  };
  policy_rule: {
    id: string;
    policy_name: string;
    rationale: string;
    policy_version: number;
    data_classification: string;
    policy_effect: string;
  };
  trace_events: Array<{
    id: string;
    event_type: string;
    actor_type: string;
    actor_name: string;
    description: string;
    status: string;
    timestamp: Date;
  }>;
}

export type { ApprovalDecision, ApprovalWithContext };

export class ApprovalService {
  constructor(private readonly prisma: PrismaClient) {}

  async approve(
    approvalRequestId: string,
    decision: ApprovalDecision,
  ): Promise<ApprovalWithContext> {
    const result = await this.prisma.$transaction(async (tx) => {
      const approval = await lockRequest(tx, approvalRequestId, decision.tenantId);
      const user = await reviewer(tx, decision);
      if (approval.status !== 'pending') throw new ConflictError(`Approval request is already ${approval.status}`);
      let mode: ReviewMode;
      try {
        mode = await verifyIndependentReview(tx, approval, user);
      } catch (error) {
        if (!(error instanceof ForbiddenError || error instanceof ConflictError)) throw error;
        // Commit a distinct refusal record without overwriting a pending decision.
        await tx.reviewEvidence.create({ data: {
          tenant_id: approval.tenant_id, subject_id: approval.id, actor_id: user.id,
          event: error instanceof ForbiddenError ? 'review_ineligible' : 'review_blocked',
        } });
        return error;
      }
      const integrity = new IntegrityService(tx as unknown as PrismaClient);

      // Atomic conditional update — only succeeds if still pending and not expired
      const updated = await tx.approvalRequest.updateMany({
        where: {
          id: approval.id,
          status: 'pending',
          expires_at: { gt: new Date() },
        },
        data: {
          status: 'approved',
          decided_at: new Date(),
          approver_name: user.name,
          reviewer_user_id: user.id,
          reviewer_person_id: mode === 'solo' ? null : user.person_id,
          decision_channel: 'dashboard',
          decision_note: decision.decision_note ?? null,
          separation_of_duties_check: mode === 'solo' ? 'not_applicable' : 'pass',
        },
      });

      // 4. If no rows updated, someone else already decided
      if (updated.count === 0) {
        const current = await tx.approvalRequest.findFirst({ where: { id: approval.id } });
        throw new ConflictError(`Approval request is already ${current?.status ?? 'decided'}`);
      }

      // Lock trace for hash chain serialization
      await tx.$queryRaw`SELECT id FROM "AuditTrace" WHERE id = ${approval.trace_id} FOR UPDATE`;

      // 5. Create AuditEvent: approval_granted
      const eventId = randomUUID();
      const timestamp = new Date();
      const verdict = mode === 'solo'
        ? `Confirmed by ${user.name}, the only workspace member (not an independent review)`
        : `Approved by ${user.name}`;
      const description = decision.decision_note ? `${verdict}: ${decision.decision_note}` : verdict;
      const hash = await integrity.computeEventHash(
        tx as unknown as PrismaClient,
        approval.trace_id,
        {
          id: eventId,
          event_type: 'approval_granted',
          actor_type: 'human_reviewer',
          actor_name: user.name,
          description,
          status: 'approved',
          timestamp,
        },
      );
      await tx.auditEvent.create({
        data: {
          id: eventId,
          tenant_id: approval.tenant_id,
          trace_id: approval.trace_id,
          agent_id: approval.agent_id,
          approval_request_id: approval.id,
          event_type: 'approval_granted',
          actor_type: 'human_reviewer',
          actor_name: user.name,
          description,
          status: 'approved',
          timestamp,
          integrity_hash: hash,
          metadata: { reviewer_user_id: user.id, review_version: 1, channel: 'dashboard', review_mode: mode },
        },
      });

      // 6. Trace stays in_progress — agent still needs to execute
      // (trace is finalized when SDK calls POST /traces/:id/outcome)

      // 7. Return with context
      return this.getApprovalWithContext(approvalRequestId, tx as unknown as PrismaClient);
    }, { isolationLevel: 'ReadCommitted' });
    if (result instanceof ForbiddenError || result instanceof ConflictError) throw result;
    return result;
  }

  async deny(
    approvalRequestId: string,
    decision: ApprovalDecision,
  ): Promise<ApprovalWithContext> {
    return this.prisma.$transaction(async (tx) => {
      const integrity = new IntegrityService(tx as unknown as PrismaClient);

      const approval = await lockRequest(tx, approvalRequestId, decision.tenantId);
      const user = await reviewer(tx, decision);

      if (!approval) throw new NotFoundError('ApprovalRequest', approvalRequestId);

      // 2. Atomic conditional deny — only succeeds if still pending and not expired
      const updated = await tx.approvalRequest.updateMany({
        where: {
          id: approval.id,
          status: 'pending',
          OR: [{ expires_at: null }, { expires_at: { gt: new Date() } }],
        },
        data: {
          status: 'denied',
          decided_at: new Date(),
          approver_name: user.name,
          reviewer_user_id: user.id,
          reviewer_person_id: user.person_id,
          decision_channel: 'dashboard',
          decision_note: decision.decision_note ?? null,
        },
      });

      // 3. If no rows updated, someone else already decided
      if (updated.count === 0) {
        const current = await tx.approvalRequest.findFirst({ where: { id: approval.id } });
        throw new ConflictError(`Approval request is already ${current?.status ?? 'decided'}`);
      }

      // Lock trace for hash chain serialization
      await tx.$queryRaw`SELECT id FROM "AuditTrace" WHERE id = ${approval.trace_id} FOR UPDATE`;

      // 4. Create AuditEvent: approval_denied
      const denyEventId = randomUUID();
      const denyTimestamp = new Date();
      const denyDescription = decision.decision_note
        ? `Denied by ${user.name}: ${decision.decision_note}`
        : `Denied by ${user.name}`;
      const denyHash = await integrity.computeEventHash(
        tx as unknown as PrismaClient,
        approval.trace_id,
        {
          id: denyEventId,
          event_type: 'approval_denied',
          actor_type: 'human_reviewer',
          actor_name: user.name,
          description: denyDescription,
          status: 'denied',
          timestamp: denyTimestamp,
        },
      );
      await tx.auditEvent.create({
        data: {
          id: denyEventId,
          tenant_id: approval.tenant_id,
          trace_id: approval.trace_id,
          agent_id: approval.agent_id,
          approval_request_id: approval.id,
          event_type: 'approval_denied',
          actor_type: 'human_reviewer',
          actor_name: user.name,
          description: denyDescription,
          status: 'denied',
          timestamp: denyTimestamp,
          integrity_hash: denyHash,
        },
      });

      // 5. Create AuditEvent: trace_closed
      const closeEventId = randomUUID();
      const closeTimestamp = new Date(denyTimestamp.getTime() + 1);
      const closeHash = await integrity.computeEventHash(
        tx as unknown as PrismaClient,
        approval.trace_id,
        {
          id: closeEventId,
          event_type: 'trace_closed',
          actor_type: 'system',
          actor_name: 'Trace Service',
          description: 'Trace completed with outcome: denied',
          status: 'closed',
          timestamp: closeTimestamp,
        },
      );
      await tx.auditEvent.create({
        data: {
          id: closeEventId,
          tenant_id: approval.tenant_id,
          trace_id: approval.trace_id,
          agent_id: approval.agent_id,
          event_type: 'trace_closed',
          actor_type: 'system',
          actor_name: 'Trace Service',
          description: 'Trace completed with outcome: denied',
          status: 'closed',
          timestamp: closeTimestamp,
          integrity_hash: closeHash,
        },
      });

      // 6. Finalize trace
      await tx.auditTrace.update({
        where: { id: approval.trace_id },
        data: {
          final_outcome: 'denied',
          completed_at: new Date(),
          integrity_hash: closeHash,
        },
      });

      // 7. Return with context
      return this.getApprovalWithContext(approvalRequestId, tx as unknown as PrismaClient);
    }, { isolationLevel: 'ReadCommitted' });
  }

  async claim(id: string, actor: ReviewActor, agent_id: string, trace_id: string) {
    return this.prisma.$transaction(async tx => {
      const row = await lockRequest(tx, id, actor.tenantId);
      if (row.agent_id !== agent_id || row.trace_id !== trace_id ||
          row.initiator_key_id !== (actor.apiKeyId ?? null) || row.initiator_user_id !== (actor.userId ?? null)) {
        throw new ForbiddenError('Release requires the original action and principal');
      }
      const solo = row.separation_of_duties_check === 'not_applicable' && row.independence_version === 1;
      if (row.status !== 'approved' || row.claimed_at || !row.reviewer_user_id ||
          !(solo || (row.separation_of_duties_check === 'pass' && row.reviewer_person_id))) {
        throw new ConflictError('No unclaimed approval');
      }
      const user = await reviewer(tx, { tenantId: actor.tenantId, userId: row.reviewer_user_id });
      if (!solo && user.person_id !== row.reviewer_person_id) throw new ForbiddenError('Reviewer identity changed');
      if ((await verifyIndependentReview(tx, row, user) === 'solo') !== solo) {
        throw new ConflictError('Workspace membership changed. Re-evaluate the action.');
      }
      const trace = await tx.auditTrace.findFirst({
        where: { id: trace_id, agent_id, tenant_id: actor.tenantId, final_outcome: 'in_progress' },
        select: { id: true },
      });
      if (!trace) throw new ConflictError('Trace is no longer executable');
      const claimed = await tx.approvalRequest.updateMany({
        where: { id, status: 'approved', claimed_at: null, expires_at: { gt: new Date() } },
        data: { claimed_at: new Date() },
      });
      if (claimed.count !== 1) throw new ConflictError('Approval already consumed or expired');
      await tx.reviewEvidence.create({ data: {
        tenant_id: actor.tenantId, subject_id: id, actor_id: actor.userId ?? actor.apiKeyId,
        event: 'execution_claimed',
      } });
      return { id, trace_id, status: 'approved', claimed: true };
    }, { isolationLevel: 'ReadCommitted' });
  }

  async getApprovalWithContext(
    approvalRequestId: string,
    db?: PrismaClient,
  ): Promise<ApprovalWithContext> {
    const client = db ?? this.prisma;

    const approval = await client.approvalRequest.findFirst({
      where: { id: approvalRequestId },
      include: {
        agent: {
          select: {
            id: true,
            name: true,
            owner_name: true,
            owner_role: true,
            team: true,
            authority_model: true,
            identity_mode: true,
            delegation_model: true,
            autonomy_tier: true,
          },
        },
        policy_rule: {
          select: {
            id: true,
            policy_name: true,
            rationale: true,
            policy_version: true,
            data_classification: true,
            policy_effect: true,
          },
        },
      },
    });

    if (!approval) throw new NotFoundError('ApprovalRequest', approvalRequestId);

    // Load trace events
    const traceEvents = await client.auditEvent.findMany({
      where: { trace_id: approval.trace_id },
      orderBy: { timestamp: 'asc' },
      select: {
        id: true,
        event_type: true,
        actor_type: true,
        actor_name: true,
        description: true,
        status: true,
        timestamp: true,
      },
    });

    return {
      ...approval,
      agent: approval.agent,
      policy_rule: approval.policy_rule,
      review_mode: await reviewMode(client, approval.tenant_id),
      trace_events: traceEvents,
      context_snapshot: approval.context_snapshot as Record<string, unknown> | null,
    };
  }

  async list(filters: {
    status?: string;
    agent_id?: string;
    limit?: number;
    offset?: number;
  }) {
    const where = {
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.agent_id ? { agent_id: filters.agent_id } : {}),
    };

    const limit = Math.min(Math.max(filters.limit ?? 20, 1), 100);
    const offset = Math.max(filters.offset ?? 0, 0);

    const pendingWhere = { status: 'pending' as const };

    const [data, total, riskCounts, oldestPending] = await Promise.all([
      this.prisma.approvalRequest.findMany({
        where,
        include: {
          agent: { select: { id: true, name: true, owner_name: true } },
        },
        orderBy: { requested_at: 'desc' },
        take: limit,
        skip: offset,
      }),
      this.prisma.approvalRequest.count({ where }),
      this.prisma.approvalRequest.groupBy({
        by: ['risk_classification'],
        where: pendingWhere,
        _count: true,
      }),
      this.prisma.approvalRequest.findFirst({
        where: pendingWhere,
        orderBy: { requested_at: 'asc' },
        select: { requested_at: true },
      }),
    ]);

    const now = Date.now();

    const enrichedData = data.map((approval) => ({
      ...approval,
      time_pending_seconds: Math.floor((now - approval.requested_at.getTime()) / 1000),
      context_snippet: approval.context_snapshot
        ? JSON.stringify(approval.context_snapshot).substring(0, 200)
        : null,
    }));

    const meta = {
      oldest_pending_seconds: oldestPending
        ? Math.floor((now - oldestPending.requested_at.getTime()) / 1000)
        : null,
      count_by_risk: {
        low: riskCounts.find(r => r.risk_classification === 'low')?._count ?? 0,
        medium: riskCounts.find(r => r.risk_classification === 'medium')?._count ?? 0,
        high: riskCounts.find(r => r.risk_classification === 'high')?._count ?? 0,
        critical: riskCounts.find(r => r.risk_classification === 'critical')?._count ?? 0,
      },
    };

    return {
      data: enrichedData,
      pagination: { total, limit, offset },
      meta,
    };
  }

  async count(filters: { status?: string }) {
    const where = {
      ...(filters.status ? { status: filters.status } : {}),
    };

    const count = await this.prisma.approvalRequest.count({ where });
    return { count };
  }
}
