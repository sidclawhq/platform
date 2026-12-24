-- Aggregate, read-only cutover inventory. No account names or credentials.
-- An eligible candidate here is a prerequisite, not permission to act.
BEGIN TRANSACTION READ ONLY;
WITH scoped AS (
  SELECT a.tenant_id, a.id, a.owner_user_id, a.registrant_user_id,
         r.id AS rule_id, o.person_id AS owner, g.person_id AS registrant,
         p.person_id AS author
  FROM "Agent" a
  JOIN "PolicyRule" r ON (r.tenant_id,r.agent_id) = (a.tenant_id,a.id)
  LEFT JOIN "User" o ON (o.tenant_id,o.id) = (a.tenant_id,a.owner_user_id)
  LEFT JOIN "User" g ON (g.tenant_id,g.id) = (a.tenant_id,a.registrant_user_id)
  LEFT JOIN "User" p ON (p.tenant_id,p.id) = (r.tenant_id,r.author_user_id)
  WHERE a.lifecycle_state = 'active' AND r.is_active AND r.policy_effect = 'approval_required'
), readiness AS (
  SELECT s.*, CASE
    WHEN owner IS NULL OR registrant IS NULL OR author IS NULL THEN 'missing_identity'
    WHEN NOT EXISTS (
      SELECT 1 FROM "User" u WHERE u.tenant_id = s.tenant_id
        AND u.role IN ('admin','reviewer') AND u.person_id IS NOT NULL
        AND u.person_id NOT IN (s.owner, s.registrant, s.author)
    ) THEN 'no_independent_reviewer'
    ELSE 'candidate_available'
  END AS state FROM scoped s
), rules AS (
  SELECT tenant_id, count(*) AS review_rules,
    count(*) FILTER (WHERE state = 'missing_identity') AS missing_identity,
    count(*) FILTER (WHERE state = 'no_independent_reviewer') AS no_reviewer,
    count(*) FILTER (WHERE state = 'candidate_available') AS with_candidate
  FROM readiness GROUP BY tenant_id
), requests AS (
  SELECT a.tenant_id,
    count(*) FILTER (WHERE a.status = 'pending') AS pending,
    count(*) FILTER (WHERE a.status = 'pending' AND
      (a.independence_version IS DISTINCT FROM 1 OR a.expires_at IS NULL
       OR a.owner_user_id_at_request IS NULL OR a.registrant_user_id_at_request IS NULL
       OR a.policy_author_user_id_at_request IS NULL
       OR a.agent_revision_at_request IS DISTINCT FROM g.governance_revision)) AS needs_reevaluation,
    count(*) FILTER (WHERE a.status = 'approved' AND t.final_outcome = 'in_progress'
      AND a.claimed_at IS NULL AND a.independence_version IS NULL) AS legacy_unresolved,
    count(*) FILTER (WHERE a.claimed_at IS NOT NULL AND t.final_outcome = 'in_progress') AS claimed_unresolved
  FROM "ApprovalRequest" a
  JOIN "AuditTrace" t ON (a.tenant_id,a.trace_id) = (t.tenant_id,t.id)
  JOIN "Agent" g ON (a.tenant_id,a.agent_id) = (g.tenant_id,g.id)
  GROUP BY a.tenant_id
)
SELECT t.id AS workspace, t.approval_release_paused,
  coalesce(r.review_rules,0) AS review_rules,
  coalesce(r.missing_identity,0) AS missing_identity,
  coalesce(r.no_reviewer,0) AS no_reviewer,
  coalesce(r.with_candidate,0) AS with_candidate,
  coalesce(q.pending,0) AS pending,
  coalesce(q.needs_reevaluation,0) AS needs_reevaluation,
  coalesce(q.legacy_unresolved,0) AS legacy_unresolved,
  coalesce(q.claimed_unresolved,0) AS claimed_unresolved
FROM "Tenant" t LEFT JOIN rules r ON r.tenant_id=t.id
LEFT JOIN requests q ON q.tenant_id=t.id ORDER BY t.id;
COMMIT;
