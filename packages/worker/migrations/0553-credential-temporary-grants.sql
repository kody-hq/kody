-- A host, package, or fill placement part that an owner added to a secret or
-- a connected account with an expiration. When it expires, only that item is removed again.
CREATE TABLE credential_temporary_grants (
	id TEXT PRIMARY KEY NOT NULL,
	credential_id TEXT NOT NULL,
	dimension TEXT NOT NULL CHECK (dimension IN ('placement', 'host', 'package')),
	value TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	created_at TEXT NOT NULL,
	-- Placement grants: what the secret stored before the change, to restore
	-- its placement origin when the expiry puts that exact placement back.
	previous_placement_json TEXT,
	previous_placement_origin TEXT,
	-- Package grants on a connected account: 'any' when the change also turned
	-- on the package list, so the expiry that empties the list turns it off.
	previous_usage_mode TEXT,
	ended_at TEXT,
	end_reason TEXT CHECK (end_reason IN ('expired', 'removed', 'credential_deleted'))
);

CREATE UNIQUE INDEX credential_temporary_grants_live
ON credential_temporary_grants (credential_id, dimension, value)
WHERE ended_at IS NULL;

CREATE INDEX credential_temporary_grants_due
ON credential_temporary_grants (expires_at)
WHERE ended_at IS NULL;

-- A later edit that removes a temporary item ends its grant, so adding the
-- item again afterwards stays. Grants already due are left for the expiry
-- itself to end and audit.
CREATE TRIGGER credential_temporary_grants_hosts_removed
AFTER UPDATE OF allowed_hosts ON secret_entries
WHEN OLD.allowed_hosts IS NOT NEW.allowed_hosts
BEGIN
	UPDATE credential_temporary_grants
	SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), end_reason = 'removed'
	WHERE credential_id = NEW.id AND dimension = 'host' AND ended_at IS NULL
		AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		AND value NOT IN (
			SELECT value FROM json_each(
				CASE WHEN json_valid(NEW.allowed_hosts) THEN NEW.allowed_hosts ELSE '[]' END
			)
		);
END;

CREATE TRIGGER credential_temporary_grants_packages_removed
AFTER UPDATE OF allowed_packages ON secret_entries
WHEN OLD.allowed_packages IS NOT NEW.allowed_packages
BEGIN
	UPDATE credential_temporary_grants
	SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), end_reason = 'removed'
	WHERE credential_id = NEW.id AND dimension = 'package' AND ended_at IS NULL
		AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		AND value NOT IN (
			SELECT value FROM json_each(
				CASE WHEN json_valid(NEW.allowed_packages) THEN NEW.allowed_packages ELSE '[]' END
			)
		);
END;

-- A null placement means anywhere, which is a later edit that keeps the part.
CREATE TRIGGER credential_temporary_grants_placement_removed
AFTER UPDATE OF placement_json ON secret_entries
WHEN OLD.placement_json IS NOT NEW.placement_json
BEGIN
	UPDATE credential_temporary_grants
	SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), end_reason = 'removed'
	WHERE credential_id = NEW.id AND dimension = 'placement' AND ended_at IS NULL
		AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		AND (
			NEW.placement_json IS NULL
			OR NOT json_valid(NEW.placement_json)
			OR json_type(NEW.placement_json, '$.' || value) IS NULL
		);
END;

CREATE TRIGGER credential_temporary_grants_credential_deleted
AFTER UPDATE OF deleted_at ON secret_entries
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
BEGIN
	UPDATE credential_temporary_grants
	SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), end_reason = 'credential_deleted'
	WHERE credential_id = NEW.id AND ended_at IS NULL;
END;

CREATE TRIGGER credential_temporary_grants_credential_removed
AFTER DELETE ON secret_entries
BEGIN
	DELETE FROM credential_temporary_grants WHERE credential_id = OLD.id;
END;

-- Connected accounts keep the same lists on user_integrations.
CREATE TRIGGER credential_temporary_grants_connection_hosts_removed
AFTER UPDATE OF required_hosts_json ON user_integrations
WHEN OLD.required_hosts_json IS NOT NEW.required_hosts_json
BEGIN
	UPDATE credential_temporary_grants
	SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), end_reason = 'removed'
	WHERE credential_id = NEW.id AND dimension = 'host' AND ended_at IS NULL
		AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		AND value NOT IN (
			SELECT value FROM json_each(
				CASE WHEN json_valid(NEW.required_hosts_json) THEN NEW.required_hosts_json ELSE '[]' END
			)
		);
END;

CREATE TRIGGER credential_temporary_grants_connection_packages_removed
AFTER UPDATE OF allowed_packages_json ON user_integrations
WHEN OLD.allowed_packages_json IS NOT NEW.allowed_packages_json
BEGIN
	UPDATE credential_temporary_grants
	SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), end_reason = 'removed'
	WHERE credential_id = NEW.id AND dimension = 'package' AND ended_at IS NULL
		AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		AND value NOT IN (
			SELECT value FROM json_each(
				CASE WHEN json_valid(NEW.allowed_packages_json) THEN NEW.allowed_packages_json ELSE '[]' END
			)
		);
END;

CREATE TRIGGER credential_temporary_grants_connection_placement_removed
AFTER UPDATE OF placement_json ON user_integrations
WHEN OLD.placement_json IS NOT NEW.placement_json
BEGIN
	UPDATE credential_temporary_grants
	SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), end_reason = 'removed'
	WHERE credential_id = NEW.id AND dimension = 'placement' AND ended_at IS NULL
		AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		AND (
			NEW.placement_json IS NULL
			OR NOT json_valid(NEW.placement_json)
			OR json_type(NEW.placement_json, '$.' || value) IS NULL
		);
END;

CREATE TRIGGER credential_temporary_grants_connection_deleted
AFTER UPDATE OF deleted_at ON user_integrations
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
BEGIN
	UPDATE credential_temporary_grants
	SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), end_reason = 'credential_deleted'
	WHERE credential_id = NEW.id AND ended_at IS NULL;
END;

CREATE TRIGGER credential_temporary_grants_connection_removed
AFTER DELETE ON user_integrations
BEGIN
	DELETE FROM credential_temporary_grants WHERE credential_id = OLD.id;
END;

-- Query, path, and body also need the owner opt-in, so taking the opt-in away
-- removes the part too.
CREATE TRIGGER credential_temporary_grants_opt_in_updated
AFTER UPDATE OF query, path, body ON credential_fill_placement_opt_ins
BEGIN
	UPDATE credential_temporary_grants
	SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), end_reason = 'removed'
	WHERE credential_id = NEW.credential_id AND dimension = 'placement' AND ended_at IS NULL
		AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		AND (
			(value = 'query' AND NEW.query = 0)
			OR (value = 'path' AND NEW.path = 0)
			OR (value = 'body' AND NEW.body = 0)
		);
END;

CREATE TRIGGER credential_temporary_grants_opt_in_deleted
AFTER DELETE ON credential_fill_placement_opt_ins
BEGIN
	UPDATE credential_temporary_grants
	SET ended_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), end_reason = 'removed'
	WHERE credential_id = OLD.credential_id AND dimension = 'placement' AND ended_at IS NULL
		AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		AND value IN ('query', 'path', 'body');
END;
