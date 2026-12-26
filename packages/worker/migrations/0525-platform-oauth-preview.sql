-- An operator may open browser sign-in for one org while the app stays
-- unlisted. The deadline limits new sign-ins, never the user's grant.
ALTER TABLE platform_oauth_apps ADD COLUMN preview_org_id TEXT REFERENCES orgs(id) ON DELETE SET NULL;
ALTER TABLE platform_oauth_apps ADD COLUMN preview_until TEXT;
-- A registration can change twice in one millisecond. Existing apps have no
-- revision until their first save by a Worker that supports previews.
ALTER TABLE platform_oauth_apps ADD COLUMN registration_revision TEXT;
CREATE INDEX platform_oauth_apps_preview_org ON platform_oauth_apps(preview_org_id)
	WHERE preview_org_id IS NOT NULL;
