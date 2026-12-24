-- Expand only. Legacy identities require explicit attestation. No historic decision is rewritten.
BEGIN;
ALTER TABLE "User"
  ADD COLUMN "person_id" TEXT,
  ADD COLUMN "identity_verified_by" TEXT,
  ADD COLUMN "identity_verified_at" TIMESTAMP(3);
ALTER TABLE "Agent"
  ADD COLUMN "owner_user_id" TEXT,
  ADD COLUMN "registrant_user_id" TEXT,
  ADD COLUMN "owner_linked_by" TEXT,
  ADD COLUMN "owner_linked_at" TIMESTAMP(3),
  ADD COLUMN "governance_revision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "PolicyRule"
  ADD COLUMN "author_user_id" TEXT;
ALTER TABLE "ApprovalRequest"
  ADD COLUMN "owner_user_id_at_request" TEXT,
  ADD COLUMN "registrant_user_id_at_request" TEXT,
  ADD COLUMN "policy_author_user_id_at_request" TEXT,
  ADD COLUMN "initiator_user_id" TEXT,
  ADD COLUMN "initiator_key_id" TEXT,
  ADD COLUMN "policy_version_at_request" INTEGER,
  ADD COLUMN "agent_revision_at_request" INTEGER,
  ADD COLUMN "reviewer_user_id" TEXT,
  ADD COLUMN "reviewer_person_id" TEXT,
  ADD COLUMN "decision_channel" TEXT,
  ADD COLUMN "independence_version" INTEGER,
  ADD COLUMN "claimed_at" TIMESTAMP(3);
-- A pending decision belongs to one agent configuration, including the whole policy set.
CREATE FUNCTION sidclaw_agent_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.governance_revision := OLD.governance_revision + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER advance_agent_revision BEFORE UPDATE ON "Agent"
  FOR EACH ROW EXECUTE FUNCTION sidclaw_agent_revision();

CREATE FUNCTION sidclaw_policy_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    UPDATE "Agent" SET governance_revision = governance_revision + 1
      WHERE id = OLD.agent_id AND tenant_id = OLD.tenant_id;
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.agent_id IS DISTINCT FROM OLD.agent_id) THEN
    UPDATE "Agent" SET governance_revision = governance_revision + 1
      WHERE id = NEW.agent_id AND tenant_id = NEW.tenant_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER advance_policy_revision AFTER INSERT OR UPDATE OR DELETE ON "PolicyRule"
  FOR EACH ROW EXECUTE FUNCTION sidclaw_policy_revision();

ALTER TABLE "ApprovalRequest" ADD CONSTRAINT independent_review_evidence CHECK (
  independence_version IS NULL OR status <> 'approved' OR (
    independence_version = 1 AND reviewer_user_id IS NOT NULL AND reviewer_person_id IS NOT NULL
    AND owner_user_id_at_request IS NOT NULL AND reviewer_user_id <> owner_user_id_at_request
    AND separation_of_duties_check = 'pass' AND expires_at IS NOT NULL
  )
);
ALTER TABLE "Tenant" ADD COLUMN approval_release_paused BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "ReviewEvidence" (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  actor_id TEXT,
  event TEXT NOT NULL,
  recorded_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ReviewEvidence_tenant_id_subject_id_recorded_at_idx"
  ON "ReviewEvidence"(tenant_id, subject_id, recorded_at);

-- Guard mixed-version writers during rollout. No pre-migration pending row
-- can be converted to a grant by an instance still using the old contract.
CREATE FUNCTION sidclaw_protect_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'approved' AND
     (OLD.independence_version IS DISTINCT FROM 1 OR NEW.independence_version IS DISTINCT FROM 1) THEN
    RAISE EXCEPTION 'Independent review requires a fresh evaluation';
  END IF;
  IF OLD.claimed_at IS NOT NULL AND NEW.claimed_at IS DISTINCT FROM OLD.claimed_at THEN
    RAISE EXCEPTION 'An execution claim is final';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_approval_release BEFORE UPDATE ON "ApprovalRequest"
  FOR EACH ROW EXECUTE FUNCTION sidclaw_protect_release();
COMMIT;
