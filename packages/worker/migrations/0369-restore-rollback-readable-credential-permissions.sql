-- rollback-safety: expand Keep persisted credential permissions readable by the previous Worker while alias-aware readers roll out.
WITH rollback_names (old, replacement) AS (
	VALUES ('secret:read', 'secret:read_local'), ('integration:view', 'integration:read')
)
INSERT OR IGNORE INTO grant_permissions (grant_id, permission)
SELECT gp.grant_id, r.replacement
FROM grant_permissions AS gp
JOIN rollback_names AS r ON r.old = gp.permission;

WITH rollback_names (old, replacement) AS (
	VALUES ('secret:read', 'secret:read_local'), ('integration:view', 'integration:read')
)
DELETE FROM grant_permissions
WHERE permission IN (SELECT old FROM rollback_names);

WITH rollback_names (old, replacement) AS (
	VALUES ('secret:read', 'secret:read_local'), ('integration:view', 'integration:read')
)
UPDATE api_tokens
SET scopes_json = (
	SELECT json_group_array(value)
	FROM (
		SELECT coalesce(r.replacement, j.value) AS value
		FROM json_each(api_tokens.scopes_json) AS j
		LEFT JOIN rollback_names AS r ON r.old = j.value
		GROUP BY coalesce(r.replacement, j.value)
		ORDER BY min(j.key)
	)
)
WHERE json_valid(scopes_json)
AND EXISTS (
	SELECT 1 FROM json_each(api_tokens.scopes_json) AS j
	JOIN rollback_names AS r ON r.old = j.value
);

WITH rollback_names (old, replacement) AS (
	VALUES ('secret:read', 'secret:read_local'), ('integration:view', 'integration:read')
)
UPDATE cli_credential_bootstrap_codes
SET scopes_json = (
	SELECT json_group_array(value)
	FROM (
		SELECT coalesce(r.replacement, j.value) AS value
		FROM json_each(cli_credential_bootstrap_codes.scopes_json) AS j
		LEFT JOIN rollback_names AS r ON r.old = j.value
		GROUP BY coalesce(r.replacement, j.value)
		ORDER BY min(j.key)
	)
)
WHERE json_valid(scopes_json)
AND EXISTS (
	SELECT 1 FROM json_each(cli_credential_bootstrap_codes.scopes_json) AS j
	JOIN rollback_names AS r ON r.old = j.value
);

WITH rollback_names (old, replacement) AS (
	VALUES ('secret:read', 'secret:read_local'), ('integration:view', 'integration:read')
)
UPDATE enablements
SET enabler_scopes_json = (
	SELECT json_group_array(value)
	FROM (
		SELECT coalesce(r.replacement, j.value) AS value
		FROM json_each(enablements.enabler_scopes_json) AS j
		LEFT JOIN rollback_names AS r ON r.old = j.value
		GROUP BY coalesce(r.replacement, j.value)
		ORDER BY min(j.key)
	)
)
WHERE json_valid(enabler_scopes_json)
AND EXISTS (
	SELECT 1 FROM json_each(enablements.enabler_scopes_json) AS j
	JOIN rollback_names AS r ON r.old = j.value
);

WITH rollback_names (old, replacement) AS (
	VALUES ('secret:read', 'secret:read_local'), ('integration:view', 'integration:read')
)
UPDATE invites
SET permissions_json = (
	SELECT json_group_array(value)
	FROM (
		SELECT coalesce(r.replacement, j.value) AS value
		FROM json_each(invites.permissions_json) AS j
		LEFT JOIN rollback_names AS r ON r.old = j.value
		GROUP BY coalesce(r.replacement, j.value)
		ORDER BY min(j.key)
	)
)
WHERE json_valid(permissions_json)
AND EXISTS (
	SELECT 1 FROM json_each(invites.permissions_json) AS j
	JOIN rollback_names AS r ON r.old = j.value
);

WITH rollback_names (old, replacement) AS (
	VALUES ('secret:read', 'secret:read_local'), ('integration:view', 'integration:read')
)
UPDATE enablements
SET paused_permission = (
	SELECT replacement FROM rollback_names
	WHERE old = enablements.paused_permission
)
WHERE paused_permission IN (SELECT old FROM rollback_names);

WITH rollback_names (old, replacement) AS (
	VALUES ('secret:read', 'secret:read_local'), ('integration:view', 'integration:read')
)
UPDATE package_app_authority
SET profile_grants_json = (
	SELECT json_group_array(json(layer))
	FROM (
		SELECT json_set(g.value, '$.permissions', json((
			SELECT json_group_array(value)
			FROM (
				SELECT coalesce(r.replacement, p.value) AS value
				FROM json_each(g.value, '$.permissions') AS p
				LEFT JOIN rollback_names AS r ON r.old = p.value
				GROUP BY coalesce(r.replacement, p.value)
				ORDER BY min(p.key)
			)
		))) AS layer
		FROM json_each(package_app_authority.profile_grants_json) AS g
		ORDER BY g.key
	)
)
WHERE json_valid(profile_grants_json)
AND EXISTS (
	SELECT 1 FROM json_each(package_app_authority.profile_grants_json) AS g
	JOIN json_each(g.value, '$.permissions') AS p
	JOIN rollback_names AS r ON r.old = p.value
);
