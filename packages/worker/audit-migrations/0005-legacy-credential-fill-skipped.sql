CREATE TABLE org_audit_events_next (
	id TEXT PRIMARY KEY NOT NULL,
	org_id TEXT NOT NULL,
	actor_user_id TEXT,
	actor_username TEXT,
	credential_kind TEXT,
	credential_id TEXT,
	action TEXT NOT NULL,
	resource_type TEXT,
	resource_id TEXT,
	target_user_id TEXT,
	result TEXT NOT NULL CHECK (
		result IN ('success', 'failure', 'denied') OR
		(action = 'credential.legacy_fill' AND result = 'skipped')
	),
	details_json TEXT,
	ip_hash TEXT,
	created_at TEXT NOT NULL
);

INSERT INTO org_audit_events_next (
	id, org_id, actor_user_id, actor_username, credential_kind, credential_id,
	action, resource_type, resource_id, target_user_id, result, details_json,
	ip_hash, created_at
)
SELECT id, org_id, actor_user_id, actor_username, credential_kind, credential_id,
	action, resource_type, resource_id, target_user_id, result, details_json,
	ip_hash, created_at
FROM org_audit_events;

DROP TABLE org_audit_events;
ALTER TABLE org_audit_events_next RENAME TO org_audit_events;

CREATE INDEX idx_org_audit_org_time
	ON org_audit_events (org_id, created_at DESC);

CREATE UNIQUE INDEX idx_org_audit_migrated_success
	ON org_audit_events (org_id)
	WHERE action = 'org.migrated' AND result = 'success';

CREATE INDEX idx_org_audit_legacy_fill_time
	ON org_audit_events (created_at)
	WHERE action = 'credential.legacy_fill';
