-- Credentials expand (ADR 0068): one `credentials` row per credential, keyed
-- by the stable id that secret entries, OAuth integrations, MCP servers, and
-- vault bindings already carry (0110). The four detail tables stay the source
-- of truth for values and settings; triggers here keep the identity row in
-- step with them, so a Worker version that predates this table keeps it
-- correct through the split-worker promotion window. Readers move onto this
-- table, and the detail tables' ids become NOT NULL keys, in a follow-up
-- migration once this one is deployed.
--
-- A later migration that rebuilds one of the detail tables (CREATE ... AS,
-- DROP, RENAME) drops that table's triggers and must recreate them.

DROP TABLE IF EXISTS __migration_assertions;
CREATE TABLE __migration_assertions (
	message TEXT NOT NULL CHECK (0)
);

INSERT INTO __migration_assertions (message)
SELECT 'a credential row has no id before the credentials backfill; aborting.'
WHERE EXISTS (SELECT 1 FROM secret_entries WHERE id IS NULL OR id = '')
	OR EXISTS (SELECT 1 FROM user_integrations WHERE id IS NULL OR id = '')
	OR EXISTS (SELECT 1 FROM secret_provider_bindings WHERE id IS NULL OR id = '')
	OR EXISTS (SELECT 1 FROM mcp_server_settings WHERE id IS NULL OR id = '');

INSERT INTO __migration_assertions (message)
SELECT 'credential id ' || id || ' names more than one row; aborting.'
FROM (
	SELECT id FROM secret_entries
	UNION ALL SELECT id FROM user_integrations
	UNION ALL SELECT id FROM mcp_server_settings
	UNION ALL SELECT id FROM secret_provider_bindings
)
GROUP BY id
HAVING COUNT(*) > 1;

CREATE TABLE credentials (
	id TEXT PRIMARY KEY NOT NULL,
	org_id TEXT NOT NULL,
	kind TEXT NOT NULL
		CHECK (kind IN ('secret', 'integration', 'mcp-server', 'vault')),
	-- Secret, integration, or MCP server name; a vault binding's provider id.
	name TEXT NOT NULL,
	-- Fill placement JSON; NULL means anywhere (and always for MCP servers).
	placement TEXT,
	created_by TEXT,
	-- Set while the row, or a secret's bucket, is soft-deleted.
	deleted_at TEXT
) WITHOUT ROWID;

CREATE INDEX credentials_org_kind_name ON credentials (org_id, kind, name);

-- Backfill. A secret entry whose bucket row is gone has no owner and stays out.
INSERT INTO credentials (id, org_id, kind, name, placement, created_by, deleted_at)
SELECT e.id, b.user_id, 'secret', e.name, e.placement_json, NULL,
	COALESCE(e.deleted_at, b.deleted_at)
FROM secret_entries e
JOIN secret_buckets b ON b.id = e.bucket_id;

INSERT INTO credentials (id, org_id, kind, name, placement, created_by, deleted_at)
SELECT id, user_id, 'integration', name, placement_json, connected_by_user_id,
	deleted_at
FROM user_integrations;

INSERT INTO credentials (id, org_id, kind, name, placement, created_by, deleted_at)
SELECT id, user_id, 'mcp-server', name, NULL, connected_by_user_id, deleted_at
FROM mcp_server_settings;

INSERT INTO credentials (id, org_id, kind, name, placement, created_by, deleted_at)
SELECT id, user_id, 'vault', provider_id, placement_json, NULL, deleted_at
FROM secret_provider_bindings;

-- Secret entries. The id arrives either with the insert or from the 0110
-- assign-id trigger's follow-up UPDATE, so both paths write the identity row.
-- Each trigger deletes then inserts: a trigger's own OR REPLACE is overridden
-- by the conflict policy of the statement that fired it.
CREATE TRIGGER secret_entries_credentials_insert
AFTER INSERT ON secret_entries
WHEN NEW.id IS NOT NULL
BEGIN
	DELETE FROM credentials WHERE id = NEW.id AND kind = 'secret';
	INSERT INTO credentials
		(id, org_id, kind, name, placement, created_by, deleted_at)
	SELECT NEW.id, b.user_id, 'secret', NEW.name, NEW.placement_json, NULL,
		COALESCE(NEW.deleted_at, b.deleted_at)
	FROM secret_buckets b WHERE b.id = NEW.bucket_id;
END;

CREATE TRIGGER secret_entries_credentials_update
AFTER UPDATE OF id, bucket_id, name, placement_json, deleted_at ON secret_entries
WHEN NEW.id IS NOT NULL
BEGIN
	DELETE FROM credentials WHERE id IN (OLD.id, NEW.id) AND kind = 'secret';
	INSERT INTO credentials
		(id, org_id, kind, name, placement, created_by, deleted_at)
	SELECT NEW.id, b.user_id, 'secret', NEW.name, NEW.placement_json, NULL,
		COALESCE(NEW.deleted_at, b.deleted_at)
	FROM secret_buckets b WHERE b.id = NEW.bucket_id;
END;

CREATE TRIGGER secret_entries_credentials_delete
AFTER DELETE ON secret_entries
WHEN OLD.id IS NOT NULL
BEGIN
	DELETE FROM credentials WHERE id = OLD.id AND kind = 'secret';
END;

-- A bucket's owner and soft-delete state apply to every secret in it.
CREATE TRIGGER secret_buckets_credentials_update
AFTER UPDATE OF user_id, deleted_at ON secret_buckets
BEGIN
	UPDATE credentials
	SET org_id = NEW.user_id,
		deleted_at = (
			SELECT COALESCE(e.deleted_at, NEW.deleted_at)
			FROM secret_entries e WHERE e.id = credentials.id
		)
	WHERE kind = 'secret'
		AND id IN (SELECT id FROM secret_entries WHERE bucket_id = NEW.id);
END;

-- OAuth integrations.
CREATE TRIGGER user_integrations_credentials_insert
AFTER INSERT ON user_integrations
WHEN NEW.id IS NOT NULL
BEGIN
	DELETE FROM credentials WHERE id = NEW.id AND kind = 'integration';
	INSERT INTO credentials
		(id, org_id, kind, name, placement, created_by, deleted_at)
	VALUES (NEW.id, NEW.user_id, 'integration', NEW.name, NEW.placement_json,
		NEW.connected_by_user_id, NEW.deleted_at);
END;

CREATE TRIGGER user_integrations_credentials_update
AFTER UPDATE OF id, user_id, name, placement_json, connected_by_user_id, deleted_at
	ON user_integrations
WHEN NEW.id IS NOT NULL
BEGIN
	DELETE FROM credentials WHERE id IN (OLD.id, NEW.id) AND kind = 'integration';
	INSERT INTO credentials
		(id, org_id, kind, name, placement, created_by, deleted_at)
	VALUES (NEW.id, NEW.user_id, 'integration', NEW.name, NEW.placement_json,
		NEW.connected_by_user_id, NEW.deleted_at);
END;

CREATE TRIGGER user_integrations_credentials_delete
AFTER DELETE ON user_integrations
WHEN OLD.id IS NOT NULL
BEGIN
	DELETE FROM credentials WHERE id = OLD.id AND kind = 'integration';
END;

-- MCP servers. The row id is the credential id and is always set.
CREATE TRIGGER mcp_server_settings_credentials_insert
AFTER INSERT ON mcp_server_settings
BEGIN
	DELETE FROM credentials WHERE id = NEW.id AND kind = 'mcp-server';
	INSERT INTO credentials
		(id, org_id, kind, name, placement, created_by, deleted_at)
	VALUES (NEW.id, NEW.user_id, 'mcp-server', NEW.name, NULL,
		NEW.connected_by_user_id, NEW.deleted_at);
END;

CREATE TRIGGER mcp_server_settings_credentials_update
AFTER UPDATE OF id, user_id, name, connected_by_user_id, deleted_at
	ON mcp_server_settings
BEGIN
	DELETE FROM credentials WHERE id IN (OLD.id, NEW.id) AND kind = 'mcp-server';
	INSERT INTO credentials
		(id, org_id, kind, name, placement, created_by, deleted_at)
	VALUES (NEW.id, NEW.user_id, 'mcp-server', NEW.name, NULL,
		NEW.connected_by_user_id, NEW.deleted_at);
END;

CREATE TRIGGER mcp_server_settings_credentials_delete
AFTER DELETE ON mcp_server_settings
BEGIN
	DELETE FROM credentials WHERE id = OLD.id AND kind = 'mcp-server';
END;

-- Vault bindings.
CREATE TRIGGER secret_provider_bindings_credentials_insert
AFTER INSERT ON secret_provider_bindings
WHEN NEW.id IS NOT NULL
BEGIN
	DELETE FROM credentials WHERE id = NEW.id AND kind = 'vault';
	INSERT INTO credentials
		(id, org_id, kind, name, placement, created_by, deleted_at)
	VALUES (NEW.id, NEW.user_id, 'vault', NEW.provider_id, NEW.placement_json,
		NULL, NEW.deleted_at);
END;

CREATE TRIGGER secret_provider_bindings_credentials_update
AFTER UPDATE OF id, user_id, provider_id, placement_json, deleted_at
	ON secret_provider_bindings
WHEN NEW.id IS NOT NULL
BEGIN
	DELETE FROM credentials WHERE id IN (OLD.id, NEW.id) AND kind = 'vault';
	INSERT INTO credentials
		(id, org_id, kind, name, placement, created_by, deleted_at)
	VALUES (NEW.id, NEW.user_id, 'vault', NEW.provider_id, NEW.placement_json,
		NULL, NEW.deleted_at);
END;

CREATE TRIGGER secret_provider_bindings_credentials_delete
AFTER DELETE ON secret_provider_bindings
WHEN OLD.id IS NOT NULL
BEGIN
	DELETE FROM credentials WHERE id = OLD.id AND kind = 'vault';
END;

DROP TABLE __migration_assertions;
