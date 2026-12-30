-- Preserve the original timestamp without treating old applications as consent.
ALTER TABLE partner_applications ADD COLUMN legacy_approved_at TEXT;
UPDATE partner_applications SET legacy_approved_at = approved_at;
ALTER TABLE partner_applications DROP COLUMN approved_at;
ALTER TABLE partner_applications ADD COLUMN clients TEXT;
ALTER TABLE partner_applications ADD COLUMN signup_invited INTEGER NOT NULL DEFAULT 0;
ALTER TABLE partner_applications ADD COLUMN invitation_sent_at TEXT;
ALTER TABLE partner_applications ADD COLUMN accepted_at TEXT;
ALTER TABLE partner_applications ADD COLUMN person_id TEXT;
ALTER TABLE partner_applications ADD COLUMN accepting_at TEXT;
ALTER TABLE partner_applications ADD COLUMN welcome_sent_at TEXT;
CREATE UNIQUE INDEX partner_application_email ON partner_applications(email)
  WHERE legacy_approved_at IS NULL;

-- Pin a fresh id, never grant access to an org based on a claimable handle.
CREATE TABLE partner_program (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  org_id TEXT NOT NULL UNIQUE,
  person_id TEXT NOT NULL
);
INSERT INTO partner_program (singleton, org_id, person_id)
SELECT 1, lower(hex(randomblob(32))), u.stable_user_id
FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
WHERE r.name = 'admin' AND u.deleted_at IS NULL AND u.deleting_at IS NULL
  AND u.suspended_at IS NULL AND u.email_verified_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM handles WHERE handle = 'kody-partners')
ORDER BY u.id LIMIT 1;

INSERT INTO orgs (id, slug, display_name, profile_visibility, plan,
  entitlement_ladder, stripe_credits_eligible, admin_credits_eligible,
  signup_welcome_credits_pending, access_epoch, created_by_user_id, created_at, updated_at)
SELECT org_id, 'kody-partners', 'Kody Partners', 'private', 'free', 'public',
  0, 0, 0, 0, person_id, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM partner_program;
INSERT INTO handles (handle, user_id, org_id, created_at)
SELECT 'kody-partners', NULL, org_id, CURRENT_TIMESTAMP FROM partner_program;
INSERT INTO org_memberships (org_id, user_id, role, created_at)
SELECT org_id, person_id, 'owner', CURRENT_TIMESTAMP FROM partner_program;
