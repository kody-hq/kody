-- Mirrors every credential's package list into `grants` as package-subject Use
-- grants (Kent, 2026-12-13), so "this package may use this credential" exists
-- as a grant row before anything reads it there. The list columns
-- (`secret_entries.allowed_packages`, `allowed_packages_json` on integrations
-- and MCP servers) still decide access; these triggers keep the grants equal
-- to them for every writer, old Worker or new, the way 0416 keeps
-- `credentials` equal to its detail rows.
--
-- A mirror grant has `backfill_source = 'allowed_packages'`, belongs to the
-- credential's org, and is live only while the credential is live and locked
-- to that package. Whether a credential is locked at all (a non-empty secret
-- list, `usage_mode = 'packages'`) stays on the credential row. No
-- access_epoch bump: no compiled access reads a package subject.
--
-- A list may name a package twice; GROUP BY keeps that to one grant.
--
-- Expand only. Rollback: drop the triggers and the index, and soft-delete the mirror grants.

-- Every trigger below finds a credential's mirror grants by resource_id.
CREATE INDEX grants_package_mirror ON grants (resource_id)
	WHERE deleted_at IS NULL AND backfill_source = 'allowed_packages';

CREATE TRIGGER secret_entries_package_grants_insert
AFTER INSERT ON secret_entries
WHEN NEW.id IS NOT NULL
BEGIN
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_id = NEW.id AND resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL
		AND (
			NEW.deleted_at IS NOT NULL
			OR NOT EXISTS (
				SELECT 1 FROM secret_buckets b
				WHERE b.id = NEW.bucket_id AND b.scope = 'user'
					AND b.deleted_at IS NULL AND b.user_id = grants.org_id
			)
			OR subject_id NOT IN (
				SELECT j.value FROM json_each(CASE WHEN json_valid(NEW.allowed_packages) THEN NEW.allowed_packages ELSE '[]' END) j
				WHERE j.type = 'text'
			)
		);
	INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, backfill_source
	)
	SELECT lower(hex(randomblob(16))), b.user_id, 'credential', NEW.id, 'package',
		j.value, 'use', b.user_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'allowed_packages'
	FROM secret_buckets b, json_each(CASE WHEN json_valid(NEW.allowed_packages) THEN NEW.allowed_packages ELSE '[]' END) j
	WHERE b.id = NEW.bucket_id AND b.scope = 'user' AND b.deleted_at IS NULL
		AND NEW.deleted_at IS NULL
		AND j.type = 'text' AND j.value != ''
		AND NOT EXISTS (
			SELECT 1 FROM grants g
			WHERE g.org_id = b.user_id AND g.resource_type = 'credential'
				AND g.resource_id = NEW.id AND g.subject_type = 'package'
				AND g.subject_id = j.value
				AND g.backfill_source = 'allowed_packages' AND g.deleted_at IS NULL
		)
	GROUP BY j.value;
END;

CREATE TRIGGER secret_entries_package_grants_update
AFTER UPDATE OF id, bucket_id, allowed_packages, deleted_at ON secret_entries
WHEN NEW.id IS NOT NULL
BEGIN
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_id = OLD.id AND resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL
		AND OLD.id IS NOT NULL AND OLD.id != NEW.id;
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_id = NEW.id AND resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL
		AND (
			NEW.deleted_at IS NOT NULL
			OR NOT EXISTS (
				SELECT 1 FROM secret_buckets b
				WHERE b.id = NEW.bucket_id AND b.scope = 'user'
					AND b.deleted_at IS NULL AND b.user_id = grants.org_id
			)
			OR subject_id NOT IN (
				SELECT j.value FROM json_each(CASE WHEN json_valid(NEW.allowed_packages) THEN NEW.allowed_packages ELSE '[]' END) j
				WHERE j.type = 'text'
			)
		);
	INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, backfill_source
	)
	SELECT lower(hex(randomblob(16))), b.user_id, 'credential', NEW.id, 'package',
		j.value, 'use', b.user_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'allowed_packages'
	FROM secret_buckets b, json_each(CASE WHEN json_valid(NEW.allowed_packages) THEN NEW.allowed_packages ELSE '[]' END) j
	WHERE b.id = NEW.bucket_id AND b.scope = 'user' AND b.deleted_at IS NULL
		AND NEW.deleted_at IS NULL
		AND j.type = 'text' AND j.value != ''
		AND NOT EXISTS (
			SELECT 1 FROM grants g
			WHERE g.org_id = b.user_id AND g.resource_type = 'credential'
				AND g.resource_id = NEW.id AND g.subject_type = 'package'
				AND g.subject_id = j.value
				AND g.backfill_source = 'allowed_packages' AND g.deleted_at IS NULL
		)
	GROUP BY j.value;
END;

CREATE TRIGGER secret_entries_package_grants_delete
AFTER DELETE ON secret_entries
WHEN OLD.id IS NOT NULL
BEGIN
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_id = OLD.id AND resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL;
END;

-- A bucket that changes org or is deleted takes its secrets' grants with it.
CREATE TRIGGER secret_buckets_package_grants_update
AFTER UPDATE OF user_id, scope, deleted_at ON secret_buckets
BEGIN
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL
		AND resource_id IN (
			SELECT e.id FROM secret_entries e WHERE e.bucket_id = NEW.id
		)
		AND (
			NEW.deleted_at IS NOT NULL OR NEW.scope != 'user'
			OR org_id != NEW.user_id
		);
	INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, backfill_source
	)
	SELECT lower(hex(randomblob(16))), NEW.user_id, 'credential', e.id, 'package',
		j.value, 'use', NEW.user_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'allowed_packages'
	FROM secret_entries e, json_each(CASE WHEN json_valid(e.allowed_packages) THEN e.allowed_packages ELSE '[]' END) j
	WHERE e.bucket_id = NEW.id AND e.id IS NOT NULL AND e.deleted_at IS NULL
		AND NEW.scope = 'user' AND NEW.deleted_at IS NULL
		AND j.type = 'text' AND j.value != ''
		AND NOT EXISTS (
			SELECT 1 FROM grants g
			WHERE g.org_id = NEW.user_id AND g.resource_type = 'credential'
				AND g.resource_id = e.id AND g.subject_type = 'package'
				AND g.subject_id = j.value
				AND g.backfill_source = 'allowed_packages' AND g.deleted_at IS NULL
		)
	GROUP BY e.id, j.value;
END;

CREATE TRIGGER user_integrations_package_grants_insert
AFTER INSERT ON user_integrations
WHEN NEW.id IS NOT NULL
BEGIN
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_id = NEW.id AND resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL
		AND (
			NEW.deleted_at IS NOT NULL OR NEW.usage_mode != 'packages'
			OR org_id != NEW.user_id
			OR subject_id NOT IN (
				SELECT j.value FROM json_each(CASE WHEN json_valid(NEW.allowed_packages_json) THEN NEW.allowed_packages_json ELSE '[]' END) j
				WHERE j.type = 'text'
			)
		);
	INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, backfill_source
	)
	SELECT lower(hex(randomblob(16))), NEW.user_id, 'credential', NEW.id, 'package',
		j.value, 'use', NEW.user_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'allowed_packages'
	FROM json_each(CASE WHEN json_valid(NEW.allowed_packages_json) THEN NEW.allowed_packages_json ELSE '[]' END) j
	WHERE NEW.deleted_at IS NULL AND NEW.usage_mode = 'packages'
		AND j.type = 'text' AND j.value != ''
		AND NOT EXISTS (
			SELECT 1 FROM grants g
			WHERE g.org_id = NEW.user_id AND g.resource_type = 'credential'
				AND g.resource_id = NEW.id AND g.subject_type = 'package'
				AND g.subject_id = j.value
				AND g.backfill_source = 'allowed_packages' AND g.deleted_at IS NULL
		)
	GROUP BY j.value;
END;

CREATE TRIGGER user_integrations_package_grants_update
AFTER UPDATE OF id, user_id, usage_mode, allowed_packages_json, deleted_at
ON user_integrations
WHEN NEW.id IS NOT NULL
BEGIN
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_id = OLD.id AND resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL
		AND OLD.id IS NOT NULL AND OLD.id != NEW.id;
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_id = NEW.id AND resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL
		AND (
			NEW.deleted_at IS NOT NULL OR NEW.usage_mode != 'packages'
			OR org_id != NEW.user_id
			OR subject_id NOT IN (
				SELECT j.value FROM json_each(CASE WHEN json_valid(NEW.allowed_packages_json) THEN NEW.allowed_packages_json ELSE '[]' END) j
				WHERE j.type = 'text'
			)
		);
	INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, backfill_source
	)
	SELECT lower(hex(randomblob(16))), NEW.user_id, 'credential', NEW.id, 'package',
		j.value, 'use', NEW.user_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'allowed_packages'
	FROM json_each(CASE WHEN json_valid(NEW.allowed_packages_json) THEN NEW.allowed_packages_json ELSE '[]' END) j
	WHERE NEW.deleted_at IS NULL AND NEW.usage_mode = 'packages'
		AND j.type = 'text' AND j.value != ''
		AND NOT EXISTS (
			SELECT 1 FROM grants g
			WHERE g.org_id = NEW.user_id AND g.resource_type = 'credential'
				AND g.resource_id = NEW.id AND g.subject_type = 'package'
				AND g.subject_id = j.value
				AND g.backfill_source = 'allowed_packages' AND g.deleted_at IS NULL
		)
	GROUP BY j.value;
END;

CREATE TRIGGER user_integrations_package_grants_delete
AFTER DELETE ON user_integrations
WHEN OLD.id IS NOT NULL
BEGIN
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_id = OLD.id AND resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL;
END;

CREATE TRIGGER mcp_server_settings_package_grants_insert
AFTER INSERT ON mcp_server_settings
WHEN NEW.id IS NOT NULL
BEGIN
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_id = NEW.id AND resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL
		AND (
			NEW.deleted_at IS NOT NULL OR NEW.usage_mode != 'packages'
			OR org_id != NEW.user_id
			OR subject_id NOT IN (
				SELECT j.value FROM json_each(CASE WHEN json_valid(NEW.allowed_packages_json) THEN NEW.allowed_packages_json ELSE '[]' END) j
				WHERE j.type = 'text'
			)
		);
	INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, backfill_source
	)
	SELECT lower(hex(randomblob(16))), NEW.user_id, 'credential', NEW.id, 'package',
		j.value, 'use', NEW.user_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'allowed_packages'
	FROM json_each(CASE WHEN json_valid(NEW.allowed_packages_json) THEN NEW.allowed_packages_json ELSE '[]' END) j
	WHERE NEW.deleted_at IS NULL AND NEW.usage_mode = 'packages'
		AND j.type = 'text' AND j.value != ''
		AND NOT EXISTS (
			SELECT 1 FROM grants g
			WHERE g.org_id = NEW.user_id AND g.resource_type = 'credential'
				AND g.resource_id = NEW.id AND g.subject_type = 'package'
				AND g.subject_id = j.value
				AND g.backfill_source = 'allowed_packages' AND g.deleted_at IS NULL
		)
	GROUP BY j.value;
END;

CREATE TRIGGER mcp_server_settings_package_grants_update
AFTER UPDATE OF id, user_id, usage_mode, allowed_packages_json, deleted_at
ON mcp_server_settings
WHEN NEW.id IS NOT NULL
BEGIN
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_id = OLD.id AND resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL
		AND OLD.id IS NOT NULL AND OLD.id != NEW.id;
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_id = NEW.id AND resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL
		AND (
			NEW.deleted_at IS NOT NULL OR NEW.usage_mode != 'packages'
			OR org_id != NEW.user_id
			OR subject_id NOT IN (
				SELECT j.value FROM json_each(CASE WHEN json_valid(NEW.allowed_packages_json) THEN NEW.allowed_packages_json ELSE '[]' END) j
				WHERE j.type = 'text'
			)
		);
	INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, backfill_source
	)
	SELECT lower(hex(randomblob(16))), NEW.user_id, 'credential', NEW.id, 'package',
		j.value, 'use', NEW.user_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'allowed_packages'
	FROM json_each(CASE WHEN json_valid(NEW.allowed_packages_json) THEN NEW.allowed_packages_json ELSE '[]' END) j
	WHERE NEW.deleted_at IS NULL AND NEW.usage_mode = 'packages'
		AND j.type = 'text' AND j.value != ''
		AND NOT EXISTS (
			SELECT 1 FROM grants g
			WHERE g.org_id = NEW.user_id AND g.resource_type = 'credential'
				AND g.resource_id = NEW.id AND g.subject_type = 'package'
				AND g.subject_id = j.value
				AND g.backfill_source = 'allowed_packages' AND g.deleted_at IS NULL
		)
	GROUP BY j.value;
END;

CREATE TRIGGER mcp_server_settings_package_grants_delete
AFTER DELETE ON mcp_server_settings
WHEN OLD.id IS NOT NULL
BEGIN
	UPDATE grants
	SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	WHERE resource_id = OLD.id AND resource_type = 'credential' AND subject_type = 'package'
		AND backfill_source = 'allowed_packages' AND deleted_at IS NULL;
END;

-- Backfill the lists that already exist.
INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, backfill_source
	)
	SELECT lower(hex(randomblob(16))), b.user_id, 'credential', e.id, 'package',
		j.value, 'use', b.user_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'allowed_packages'
	FROM secret_entries e
	INNER JOIN secret_buckets b ON b.id = e.bucket_id, json_each(CASE WHEN json_valid(e.allowed_packages) THEN e.allowed_packages ELSE '[]' END) j
	WHERE b.scope = 'user' AND b.deleted_at IS NULL
		AND e.id IS NOT NULL AND e.deleted_at IS NULL
		AND j.type = 'text' AND j.value != ''
		AND NOT EXISTS (
			SELECT 1 FROM grants g
			WHERE g.org_id = b.user_id AND g.resource_type = 'credential'
				AND g.resource_id = e.id AND g.subject_type = 'package'
				AND g.subject_id = j.value
				AND g.backfill_source = 'allowed_packages' AND g.deleted_at IS NULL
		)
	GROUP BY e.id, j.value;

	INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, backfill_source
	)
	SELECT lower(hex(randomblob(16))), c.user_id, 'credential', c.id, 'package',
		j.value, 'use', c.user_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'allowed_packages'
	FROM user_integrations c, json_each(CASE WHEN json_valid(c.allowed_packages_json) THEN c.allowed_packages_json ELSE '[]' END) j
	WHERE c.id IS NOT NULL AND c.deleted_at IS NULL
		AND c.usage_mode = 'packages'
		AND j.type = 'text' AND j.value != ''
		AND NOT EXISTS (
			SELECT 1 FROM grants g
			WHERE g.org_id = c.user_id AND g.resource_type = 'credential'
				AND g.resource_id = c.id AND g.subject_type = 'package'
				AND g.subject_id = j.value
				AND g.backfill_source = 'allowed_packages' AND g.deleted_at IS NULL
		)
	GROUP BY c.id, j.value;

	INSERT INTO grants (
		id, org_id, resource_type, resource_id, subject_type, subject_id,
		preset, created_by_user_id, created_at, updated_at, backfill_source
	)
	SELECT lower(hex(randomblob(16))), c.user_id, 'credential', c.id, 'package',
		j.value, 'use', c.user_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'allowed_packages'
	FROM mcp_server_settings c, json_each(CASE WHEN json_valid(c.allowed_packages_json) THEN c.allowed_packages_json ELSE '[]' END) j
	WHERE c.id IS NOT NULL AND c.deleted_at IS NULL
		AND c.usage_mode = 'packages'
		AND j.type = 'text' AND j.value != ''
		AND NOT EXISTS (
			SELECT 1 FROM grants g
			WHERE g.org_id = c.user_id AND g.resource_type = 'credential'
				AND g.resource_id = c.id AND g.subject_type = 'package'
				AND g.subject_id = j.value
				AND g.backfill_source = 'allowed_packages' AND g.deleted_at IS NULL
		)
	GROUP BY c.id, j.value;
