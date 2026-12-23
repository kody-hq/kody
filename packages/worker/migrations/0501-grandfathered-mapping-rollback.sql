CREATE VIEW grandfathered_mapping_rollback AS
SELECT id, org_id, package_id,
	CASE WHEN json_valid(grandfathered_json)
		THEN json_extract(grandfathered_json, '$.revision') END AS revision
FROM credential_mappings
WHERE target = 'org' AND updated_by_user_id IS NULL AND grandfathered_json IS NOT NULL;

CREATE TRIGGER grandfathered_mapping_rollback_delete
INSTEAD OF DELETE ON grandfathered_mapping_rollback
WHEN OLD.revision IS NOT NULL
BEGIN
	UPDATE credential_mappings
	SET grandfathered_json = json_set(grandfathered_json, '$.rollbackDeletion', 1)
	WHERE id = OLD.id;
	DELETE FROM credential_mappings WHERE id = OLD.id;
END;

DROP VIEW credential_mapping_outbox_decisions;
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
	END AS credential_refs_json
FROM (
	SELECT id, org_id, created_at, json_extract(payload_json, '$.action') AS action,
		json_extract(payload_json, '$.resourceType') AS resource_type,
		json_extract(payload_json, '$.resourceId') AS resource_id,
		json_extract(payload_json, '$.result') AS result,
		json_extract(payload_json, '$.detailsJson') AS details
	FROM org_audit_outbox
) event
WHERE (action = 'credential.mapping.update' AND resource_type = 'package'
		AND json_extract(details, '$.reason') IS NOT 'legacy_migration_grandfathered')
	OR (action = 'approval.bundle.deny' AND result = 'success'
		AND json_extract(details, '$.type') = 'credential-picks');

DROP TRIGGER credential_mapping_record_removal;
CREATE TRIGGER credential_mapping_record_removal
AFTER DELETE ON credential_mappings
WHEN CASE WHEN json_valid(OLD.grandfathered_json)
	THEN json_extract(OLD.grandfathered_json, '$.rollbackDeletion') IS NOT 1 ELSE 1 END
BEGIN
	INSERT INTO credential_mapping_removals (org_id, package_id, need_key)
	VALUES (OLD.org_id, OLD.package_id, OLD.need_key)
	ON CONFLICT DO NOTHING;
END;

DROP TRIGGER credential_mapping_decisions_remove;
CREATE TRIGGER credential_mapping_decisions_remove
AFTER DELETE ON credential_mappings
WHEN CASE WHEN json_valid(OLD.grandfathered_json)
	THEN json_extract(OLD.grandfathered_json, '$.rollbackDeletion') IS NOT 1 ELSE 1 END
BEGIN
	INSERT INTO credential_mapping_decisions
		(org_id, package_id, need_key, kind, credential_refs_json, decided_at)
	VALUES (OLD.org_id, OLD.package_id, OLD.need_key, 'removed', OLD.credential_ids_json,
		strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
	ON CONFLICT DO UPDATE SET credential_refs_json = excluded.credential_refs_json,
		decided_at = excluded.decided_at WHERE excluded.decided_at >= decided_at;
END;
