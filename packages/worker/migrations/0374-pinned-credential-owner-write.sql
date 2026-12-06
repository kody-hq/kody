CREATE TABLE pinned_credential_owner_write_stage (
	grant_id TEXT PRIMARY KEY,
	org_id TEXT NOT NULL,
	credential_id TEXT NOT NULL,
	person_id TEXT NOT NULL
);

INSERT INTO pinned_credential_owner_write_stage
SELECT lower(hex(randomblob(16))), i.app_owner_id, i.id, c.user_id
FROM user_integrations i
JOIN credential_org_grants c ON c.credential_id = i.id AND c.org_id = i.app_owner_id
JOIN users u ON u.stable_user_id = c.user_id AND u.deleted_at IS NULL
	AND COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id) = i.user_id
JOIN org_memberships m ON m.org_id = c.org_id AND m.user_id = c.user_id AND m.deleted_at IS NULL
JOIN orgs o ON o.id = i.app_owner_id AND o.deleted_at IS NULL
JOIN user_oauth_apps a ON a.user_id = i.app_owner_id AND a.slug = i.app_slug AND a.deleted_at IS NULL
WHERE i.deleted_at IS NULL AND i.app_owner_id <> i.user_id
	AND NOT EXISTS (
		SELECT 1 FROM grants g WHERE g.org_id = c.org_id AND g.resource_type = 'credential'
			AND g.resource_id = i.id AND g.subject_type = 'user' AND g.subject_id = c.user_id
	);

INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type,
	subject_id, created_by_user_id, created_at, updated_at, origin)
SELECT grant_id, org_id, 'credential', credential_id, 'user', person_id, person_id,
	strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'created'
FROM pinned_credential_owner_write_stage s
WHERE NOT EXISTS (
	SELECT 1 FROM grants g WHERE g.org_id = s.org_id AND g.resource_type = 'credential'
		AND g.resource_id = s.credential_id AND g.subject_type = 'user' AND g.subject_id = s.person_id
)
ON CONFLICT DO NOTHING;

INSERT INTO grant_permissions (grant_id, permission)
SELECT g.id, 'integration:write' FROM pinned_credential_owner_write_stage s
JOIN grants g ON g.id = s.grant_id;

UPDATE orgs SET access_epoch = access_epoch + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id IN (SELECT s.org_id FROM pinned_credential_owner_write_stage s JOIN grants g ON g.id = s.grant_id);

DROP TABLE pinned_credential_owner_write_stage;
