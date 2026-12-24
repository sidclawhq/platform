-- A workspace with exactly one member has nobody else who could review. Its
-- admin may confirm an action, recorded as 'not_applicable' and never as an
-- independent review. Decisions in larger workspaces keep the strict evidence.
BEGIN;
ALTER TABLE "ApprovalRequest" DROP CONSTRAINT independent_review_evidence;
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT independent_review_evidence CHECK (
  independence_version IS NULL OR status <> 'approved' OR (
    independence_version = 1 AND reviewer_user_id IS NOT NULL AND expires_at IS NOT NULL
    AND (
      (separation_of_duties_check = 'pass' AND reviewer_person_id IS NOT NULL
        AND owner_user_id_at_request IS NOT NULL AND reviewer_user_id <> owner_user_id_at_request)
      OR (separation_of_duties_check = 'not_applicable' AND reviewer_person_id IS NULL)
    )
  )
);

-- Sign-in limits shared by every server instance. Keys are hashes.
CREATE TABLE "AuthThrottle" (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "AuthThrottle_reset_at_idx" ON "AuthThrottle"(reset_at);
COMMIT;
