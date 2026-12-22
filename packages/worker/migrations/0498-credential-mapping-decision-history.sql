CREATE INDEX idx_org_audit_outbox_org_time
	ON org_audit_outbox (org_id, created_at DESC);

CREATE INDEX idx_org_audit_outbox_pending_mapping
	ON org_audit_outbox (
		org_id,
		CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.resourceId') END,
		coalesce(CASE WHEN json_valid(payload_json) THEN
			CASE WHEN json_valid(json_extract(payload_json, '$.detailsJson'))
				THEN json_extract(json_extract(payload_json, '$.detailsJson'), '$.needKey') END END, '')
	)
	WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.action') END
		= 'credential.mapping.update';

CREATE INDEX idx_credential_mappings_package_need
	ON credential_mappings (org_id, package_id, need_key);

CREATE INDEX idx_credential_migration_denial_claim
	ON approval_bundle_decisions (item_key, bundle_id)
	WHERE decision = 'denied' AND finalized_at IS NULL AND item_key LIKE 'credential-picks:%';

CREATE TABLE credential_mapping_history_coverage (
	org_id TEXT PRIMARY KEY NOT NULL,
	cutoff_at TEXT NOT NULL,
	cursor_at TEXT NOT NULL DEFAULT '',
	cursor_rowid INTEGER,
	next_batch_at TEXT NOT NULL DEFAULT '',
	lease_id TEXT,
	complete_at TEXT
);

CREATE TABLE credential_mapping_decisions (
	org_id TEXT NOT NULL,
	package_id TEXT NOT NULL,
	need_key TEXT NOT NULL,
	kind TEXT NOT NULL CHECK (kind IN ('changed', 'removed', 'declined')),
	credential_refs_json TEXT,
	decided_at TEXT NOT NULL,
	PRIMARY KEY (org_id, package_id, need_key, kind)
);

CREATE TABLE credential_policy_history (
	org_id TEXT NOT NULL,
	credential_id TEXT NOT NULL,
	changed_at REAL NOT NULL,
	PRIMARY KEY (org_id, credential_id)
);

CREATE TABLE legacy_credential_migration_outcomes (
	org_id TEXT NOT NULL,
	package_id TEXT NOT NULL,
	commit_sha TEXT NOT NULL,
	need_key TEXT NOT NULL,
	details_json TEXT NOT NULL,
	recorded_at TEXT NOT NULL,
	PRIMARY KEY (org_id, package_id, commit_sha, need_key)
);

CREATE TRIGGER credential_migration_history_purge
AFTER DELETE ON orgs
BEGIN
	DELETE FROM credential_mapping_history_coverage WHERE org_id = OLD.id;
	DELETE FROM credential_mapping_decisions WHERE org_id = OLD.id;
	DELETE FROM credential_policy_history WHERE org_id = OLD.id;
	DELETE FROM legacy_credential_migration_outcomes WHERE org_id = OLD.id;
END;

CREATE VIEW credential_policy_outbox_events AS
SELECT id, org_id, json_extract(payload_json, '$.resourceId') AS credential_id,
	julianday(created_at) AS changed_at
FROM org_audit_outbox
WHERE json_extract(payload_json, '$.resourceType') IN ('credential', 'secret', 'integration')
	AND json_extract(payload_json, '$.result') = 'success'
	AND (
		json_extract(payload_json, '$.action') IN (
			'credential.renamed', 'credential.fields_updated', 'credential.hosts_updated',
			'credential.allowed_packages_updated', 'credential.placement_declaration_repaired',
			'credential.pinned_connection_moved'
		)
		OR (json_extract(payload_json, '$.action') = 'credential.details_updated' AND EXISTS (
			SELECT 1 FROM json_each(json_extract(payload_json, '$.detailsJson'), '$.fields')
			WHERE value IN ('name', 'provider', 'inject', 'placement', 'hosts', 'account_label', 'config')
		))
	);

CREATE VIEW legacy_credential_migration_outbox_outcomes AS
SELECT id, org_id, package_id, json_extract(details, '$.servingCommit') AS commit_sha,
	json_extract(details, '$.needKey') AS need_key, details, created_at
FROM (
	SELECT id, org_id, created_at, json_extract(payload_json, '$.resourceId') AS package_id,
		json_extract(payload_json, '$.detailsJson') AS details
	FROM org_audit_outbox
	WHERE json_extract(payload_json, '$.action') = 'package.serving.legacy_credential_migration'
)
WHERE package_id IS NOT NULL AND json_type(details, '$.servingCommit') = 'text'
	AND json_type(details, '$.needKey') = 'text';

CREATE VIEW credential_mapping_outbox_decisions AS
SELECT id, org_id, created_at,
	CASE WHEN action = 'approval.bundle.deny'
		THEN json_extract(details, '$.packageId') ELSE resource_id END AS package_id,
	CASE WHEN action = 'approval.bundle.deny' THEN ''
		ELSE coalesce(json_extract(details, '$.needKey'), '') END AS need_key,
	CASE WHEN action = 'approval.bundle.deny' THEN 'declined'
		WHEN json_type(details, '$.afterCredentialIds') IN ('null', 'array')
			AND coalesce(json_array_length(details, '$.afterCredentialIds'), 0) = 0
		THEN 'removed' ELSE 'changed' END AS kind,
	CASE WHEN json_type(details, '$.afterCredentialIds') = 'array'
			AND json_array_length(details, '$.afterCredentialIds') > 0
		THEN json_extract(details, '$.afterCredentialIds')
		WHEN json_type(details, '$.beforeCredentialIds') = 'array'
		THEN json_extract(details, '$.beforeCredentialIds')
		WHEN json_extract(details, '$.reason') = 'legacy_migration_grandfathered'
		THEN (SELECT m.credential_ids_json FROM credential_mappings m
			WHERE m.org_id = event.org_id AND m.package_id = event.resource_id
				AND m.need_key = json_extract(event.details, '$.needKey') AND m.target = 'org'
				AND m.person_user_id = '' AND m.enablement_id = '')
	END AS credential_refs_json
FROM (
	SELECT id, org_id, created_at, json_extract(payload_json, '$.action') AS action,
		json_extract(payload_json, '$.resourceType') AS resource_type,
		json_extract(payload_json, '$.resourceId') AS resource_id,
		json_extract(payload_json, '$.result') AS result,
		json_extract(payload_json, '$.detailsJson') AS details
	FROM org_audit_outbox
) event
WHERE (action = 'credential.mapping.update' AND resource_type = 'package')
	OR (action = 'approval.bundle.deny' AND result = 'success'
		AND json_extract(details, '$.type') = 'credential-picks');

CREATE TRIGGER credential_mapping_decisions_enqueue
AFTER INSERT ON org_audit_outbox
WHEN json_valid(NEW.payload_json)
BEGIN
	INSERT INTO credential_mapping_decisions
		(org_id, package_id, need_key, kind, credential_refs_json, decided_at)
	SELECT org_id, package_id, need_key, kind, credential_refs_json, created_at
	FROM credential_mapping_outbox_decisions WHERE id = NEW.id AND package_id IS NOT NULL
	ON CONFLICT DO UPDATE SET credential_refs_json = excluded.credential_refs_json,
		decided_at = excluded.decided_at WHERE excluded.decided_at > decided_at;
	INSERT INTO credential_policy_history (org_id, credential_id, changed_at)
	SELECT org_id, credential_id, changed_at FROM credential_policy_outbox_events
	WHERE id = NEW.id AND credential_id IS NOT NULL
	ON CONFLICT DO UPDATE SET changed_at = max(credential_policy_history.changed_at, excluded.changed_at);
	INSERT INTO legacy_credential_migration_outcomes
		(org_id, package_id, commit_sha, need_key, details_json, recorded_at)
	SELECT org_id, package_id, commit_sha, need_key, details, created_at
	FROM legacy_credential_migration_outbox_outcomes WHERE id = NEW.id
	ON CONFLICT DO UPDATE SET details_json = excluded.details_json,
		recorded_at = excluded.recorded_at WHERE excluded.recorded_at >= recorded_at;
END;

-- An outbox row that predates this migration can drain while history is paged.
CREATE TRIGGER credential_mapping_decisions_deliver
BEFORE DELETE ON org_audit_outbox
WHEN json_valid(OLD.payload_json)
BEGIN
	INSERT INTO credential_mapping_decisions
		(org_id, package_id, need_key, kind, credential_refs_json, decided_at)
	SELECT org_id, package_id, need_key, kind, credential_refs_json, created_at
	FROM credential_mapping_outbox_decisions WHERE id = OLD.id AND package_id IS NOT NULL
	ON CONFLICT DO UPDATE SET credential_refs_json = excluded.credential_refs_json,
		decided_at = excluded.decided_at WHERE excluded.decided_at > decided_at;
	INSERT INTO credential_policy_history (org_id, credential_id, changed_at)
	SELECT org_id, credential_id, changed_at FROM credential_policy_outbox_events
	WHERE id = OLD.id AND credential_id IS NOT NULL
	ON CONFLICT DO UPDATE SET changed_at = max(credential_policy_history.changed_at, excluded.changed_at);
	INSERT INTO legacy_credential_migration_outcomes
		(org_id, package_id, commit_sha, need_key, details_json, recorded_at)
	SELECT org_id, package_id, commit_sha, need_key, details, created_at
	FROM legacy_credential_migration_outbox_outcomes WHERE id = OLD.id
	ON CONFLICT DO UPDATE SET details_json = excluded.details_json,
		recorded_at = excluded.recorded_at WHERE excluded.recorded_at > recorded_at;
END;

CREATE TRIGGER credential_mapping_decisions_remove
AFTER DELETE ON credential_mappings
BEGIN
	INSERT INTO credential_mapping_decisions
		(org_id, package_id, need_key, kind, credential_refs_json, decided_at)
	VALUES (OLD.org_id, OLD.package_id, OLD.need_key, 'removed', OLD.credential_ids_json,
		strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
	ON CONFLICT DO UPDATE SET credential_refs_json = excluded.credential_refs_json,
		decided_at = excluded.decided_at WHERE excluded.decided_at >= decided_at;
END;

CREATE TRIGGER credential_mapping_decisions_deny
AFTER UPDATE OF finalized_at ON approval_bundle_decisions
WHEN NEW.decision = 'denied' AND NEW.finalized_at IS NOT NULL
	AND NEW.item_key LIKE 'credential-picks:%'
BEGIN
	INSERT INTO credential_mapping_decisions (org_id, package_id, need_key, kind, decided_at)
	SELECT p.org_id, p.package_id, '', 'declined', NEW.decided_at
	FROM approval_bundles b JOIN credential_mapping_proposals p ON p.org_id = b.org_id
	WHERE b.id = NEW.bundle_id AND p.id = substr(NEW.item_key, length('credential-picks:') + 1)
	ON CONFLICT DO UPDATE SET decided_at = excluded.decided_at
		WHERE excluded.decided_at >= decided_at;
END;

-- Include surviving older denials that may not have a delivered audit event.
INSERT INTO credential_mapping_decisions (org_id, package_id, need_key, kind, decided_at)
SELECT p.org_id, p.package_id, '', 'declined', MAX(d.decided_at)
FROM approval_bundle_decisions d
JOIN approval_bundles b ON b.id = d.bundle_id
JOIN credential_mapping_proposals p
	ON p.id = substr(d.item_key, length('credential-picks:') + 1) AND p.org_id = b.org_id
WHERE d.decision = 'denied' AND d.finalized_at IS NOT NULL
	AND d.item_key LIKE 'credential-picks:%'
GROUP BY p.org_id, p.package_id;
