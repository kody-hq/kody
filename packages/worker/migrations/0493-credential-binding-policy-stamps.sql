ALTER TABLE secret_entries ADD COLUMN policy_changed_at TEXT;
ALTER TABLE user_integrations ADD COLUMN policy_changed_at TEXT;

UPDATE secret_entries SET policy_changed_at = updated_at;
UPDATE user_integrations SET policy_changed_at = created_at;

-- Keep policy versions separate from token refresh and value rotation.
-- Advance at least one millisecond, even for two edits in the same batch.
CREATE TRIGGER secret_entries_policy_insert
AFTER INSERT ON secret_entries
BEGIN
	UPDATE secret_entries SET policy_changed_at = NEW.created_at WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER secret_entries_policy_update
AFTER UPDATE OF name, bucket_id, kind, provider, inject_json, placement_json, allowed_hosts, allowed_packages, deleted_at ON secret_entries
WHEN OLD.name IS NOT NEW.name
	OR OLD.bucket_id IS NOT NEW.bucket_id
	OR OLD.kind IS NOT NEW.kind
	OR OLD.provider IS NOT NEW.provider
	OR OLD.inject_json IS NOT NEW.inject_json
	OR OLD.placement_json IS NOT NEW.placement_json
	OR OLD.allowed_hosts IS NOT NEW.allowed_hosts
	OR OLD.allowed_packages IS NOT NEW.allowed_packages
	OR OLD.deleted_at IS NOT NEW.deleted_at
BEGIN
	UPDATE secret_entries SET policy_changed_at = max(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', policy_changed_at, '+0.001 seconds'), ''))
	WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER user_integrations_policy_insert
AFTER INSERT ON user_integrations
BEGIN
	UPDATE user_integrations SET policy_changed_at = NEW.created_at WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER user_integrations_policy_update
AFTER UPDATE OF name, user_id, provider, inject_json, placement_json, required_hosts_json, allowed_packages_json, usage_mode, app_slug, platform_app_slug, app_owner_id, account_label, connected_by_user_id, oauth_grant_version, deleted_at ON user_integrations
WHEN OLD.name IS NOT NEW.name
	OR OLD.user_id IS NOT NEW.user_id
	OR OLD.provider IS NOT NEW.provider
	OR OLD.inject_json IS NOT NEW.inject_json
	OR OLD.placement_json IS NOT NEW.placement_json
	OR OLD.required_hosts_json IS NOT NEW.required_hosts_json
	OR OLD.allowed_packages_json IS NOT NEW.allowed_packages_json
	OR OLD.usage_mode IS NOT NEW.usage_mode
	OR OLD.app_slug IS NOT NEW.app_slug
	OR OLD.platform_app_slug IS NOT NEW.platform_app_slug
	OR COALESCE(OLD.app_owner_id, OLD.user_id) IS NOT COALESCE(NEW.app_owner_id, NEW.user_id)
	OR OLD.account_label IS NOT NEW.account_label
	OR OLD.connected_by_user_id IS NOT NEW.connected_by_user_id
	OR OLD.oauth_grant_version IS NOT NEW.oauth_grant_version
	OR OLD.deleted_at IS NOT NEW.deleted_at
BEGIN
	UPDATE user_integrations SET policy_changed_at = max(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', policy_changed_at, '+0.001 seconds'), ''))
	WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER credential_fill_placement_policy_insert
AFTER INSERT ON credential_fill_placement_opt_ins
BEGIN
	UPDATE secret_entries SET policy_changed_at = max(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', policy_changed_at, '+0.001 seconds'), ''))
	WHERE id = NEW.credential_id;
	UPDATE user_integrations SET policy_changed_at = max(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', policy_changed_at, '+0.001 seconds'), ''))
	WHERE id = NEW.credential_id;
END;

CREATE TRIGGER credential_fill_placement_policy_update
AFTER UPDATE OF query, path, body ON credential_fill_placement_opt_ins
WHEN OLD.query IS NOT NEW.query OR OLD.path IS NOT NEW.path OR OLD.body IS NOT NEW.body
BEGIN
	UPDATE secret_entries SET policy_changed_at = max(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', policy_changed_at, '+0.001 seconds'), ''))
	WHERE id = NEW.credential_id;
	UPDATE user_integrations SET policy_changed_at = max(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', policy_changed_at, '+0.001 seconds'), ''))
	WHERE id = NEW.credential_id;
END;

CREATE TRIGGER credential_fill_placement_policy_delete
AFTER DELETE ON credential_fill_placement_opt_ins
BEGIN
	UPDATE secret_entries SET policy_changed_at = max(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', policy_changed_at, '+0.001 seconds'), ''))
	WHERE id = OLD.credential_id;
	UPDATE user_integrations SET policy_changed_at = max(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', policy_changed_at, '+0.001 seconds'), ''))
	WHERE id = OLD.credential_id;
END;

CREATE TRIGGER user_oauth_apps_host_policy_update
AFTER UPDATE OF api_base_url ON user_oauth_apps
WHEN OLD.api_base_url IS NOT NEW.api_base_url
BEGIN
	UPDATE user_integrations SET policy_changed_at = max(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', policy_changed_at, '+0.001 seconds'), ''))
	WHERE app_slug = NEW.slug AND COALESCE(app_owner_id, user_id) = NEW.user_id;
END;

CREATE TRIGGER platform_oauth_apps_host_policy_update
AFTER UPDATE OF api_base_url, required_hosts_json ON platform_oauth_apps
WHEN OLD.api_base_url IS NOT NEW.api_base_url OR OLD.required_hosts_json IS NOT NEW.required_hosts_json
BEGIN
	UPDATE user_integrations SET policy_changed_at = max(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', policy_changed_at, '+0.001 seconds'), ''))
	WHERE platform_app_slug = NEW.slug;
END;
