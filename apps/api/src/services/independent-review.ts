import type { ApprovalRequest, Prisma } from '../generated/prisma/index.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../errors.js';

export interface ReviewActor {
  tenantId: string;
  userId?: string;
  apiKeyId?: string;
}

export async function lockRequest(tx: Prisma.TransactionClient, id: string, tenantId: string) {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "ApprovalRequest" WHERE id = ${id} AND tenant_id = ${tenantId} FOR UPDATE
  `;
  if (!locked.length) throw new NotFoundError('ApprovalRequest', id);
  return tx.approvalRequest.findFirstOrThrow({ where: { id, tenant_id: tenantId } });
}

export async function reviewer(tx: Prisma.TransactionClient, actor: ReviewActor) {
  if (!actor.userId || actor.apiKeyId) throw new ForbiddenError('A signed-in human reviewer is required');
  // Serialize decisions with membership revocation. Read committed ensures
  // that a contender sees the row committed by the previous lock holder.
  await tx.$queryRaw`SELECT id FROM "User" WHERE tenant_id = ${actor.tenantId} AND id = ${actor.userId} FOR SHARE`;
  const user = await tx.user.findFirst({
    where: { id: actor.userId, tenant_id: actor.tenantId, role: { in: ['admin', 'reviewer'] } },
    select: { id: true, name: true, role: true, person_id: true },
  });
  if (!user) throw new ForbiddenError('Reviewer membership required');
  return user;
}

export type ReviewMode = 'independent' | 'solo';

/**
 * 'solo' when the workspace has a single member, who must be an admin. There
 * is nobody else to ask, so that person may confirm an action themselves. It
 * is recorded as a confirmation, never as an independent review. Adding a
 * second member ends this at once, also for confirmations not yet used.
 */
export async function reviewMode(
  tx: Pick<Prisma.TransactionClient, 'user'>, tenantId: string,
): Promise<ReviewMode> {
  const members = await tx.user.findMany({ where: { tenant_id: tenantId }, select: { role: true }, take: 2 });
  return members.length === 1 && members[0]!.role === 'admin' ? 'solo' : 'independent';
}

// Both approval and release consult the same snapshot. Missing legacy evidence
// requires reevaluation, never a name-based or membership-count fallback.
export async function verifyIndependentReview(
  tx: Prisma.TransactionClient, row: ApprovalRequest, user: { id: string; person_id: string | null },
): Promise<ReviewMode> {
  const [workspace] = await tx.$queryRaw<{ approval_release_paused: boolean }[]>`
    SELECT approval_release_paused FROM "Tenant" WHERE id = ${row.tenant_id} FOR SHARE
  `;
  if (!workspace || workspace.approval_release_paused) {
    throw new ConflictError('Independent releases are paused in this workspace');
  }
  const owner = row.owner_user_id_at_request;
  const registrant = row.registrant_user_id_at_request;
  const author = row.policy_author_user_id_at_request;
  const tenant_id = row.tenant_id;
  const mode = await reviewMode(tx, tenant_id);
  if (row.independence_version !== 1 || !row.expires_at || row.expires_at <= new Date() ||
      (mode === 'independent' && (!owner || !registrant || !author)) || !row.agent_revision_at_request || !row.policy_version_at_request ||
      Boolean(row.initiator_key_id) === Boolean(row.initiator_user_id)) {
    throw new ConflictError('Review context incomplete or expired. Verify ownership and policy, then re-evaluate.');
  }
  // The migration increments this row on every agent or policy change.
  await tx.$queryRaw`SELECT id FROM "Agent" WHERE tenant_id = ${tenant_id} AND id = ${row.agent_id} FOR SHARE`;
  const agent = await tx.agent.findFirst({
    where: { id: row.agent_id, tenant_id, owner_user_id: owner, registrant_user_id: registrant,
      lifecycle_state: 'active', governance_revision: row.agent_revision_at_request },
    select: { id: true },
  });
  const rule = await tx.policyRule.findFirst({
    where: { id: row.policy_rule_id, tenant_id, agent_id: row.agent_id, is_active: true,
      policy_version: row.policy_version_at_request, author_user_id: author, policy_effect: 'approval_required' },
    select: { id: true },
  });
  if (!agent || !rule) throw new ConflictError('Agent or policy changed. Re-evaluate the action.');
  if (mode === 'solo') return mode;
  if (!owner || !registrant || !author) throw new ConflictError('Review context incomplete');
  const conflicts = new Set([owner, registrant, author]);
  if (row.initiator_user_id) conflicts.add(row.initiator_user_id);
  await tx.$queryRaw`SELECT id FROM "User" WHERE tenant_id = ${tenant_id}
    AND id IN (${owner}, ${registrant}, ${author}, ${row.initiator_user_id ?? owner}) FOR SHARE`;
  const people = await tx.user.findMany({
    where: { tenant_id, id: { in: [...conflicts] } }, select: { person_id: true },
  });
  if (!user.person_id || people.length !== conflicts.size || people.some(person => !person.person_id)) {
    throw new ForbiddenError('Verified workspace identities are required for independent review');
  }
  if (conflicts.has(user.id) || people.some(person => person.person_id === user.person_id)) {
    throw new ForbiddenError('An independent reviewer is required (separation of duties)');
  }
  return mode;
}
