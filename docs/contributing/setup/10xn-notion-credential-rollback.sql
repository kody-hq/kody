-- Run once, by an APP_DB operator, after the grandfathered_mapping_rollback
-- view ships. Safe to retry. Do not run as a deployment migration.
UPDATE credential_mappings AS m
SET grandfathered_json = json_set(m.grandfathered_json, '$.revision', '6519f800491f5cda79ab88da30ed934989690e9a')
WHERE m.package_id = '90e01fe2-016a-4963-b91c-d733fd30ef03'
	AND m.need_key = 'NOTION_AD_TRACKER_API_KEY'
	AND m.target = 'org' AND m.updated_by_user_id IS NULL
	AND CASE WHEN json_valid(m.grandfathered_json)
		THEN json_type(m.grandfathered_json, '$.revision') IS NULL END
	AND m.created_at = m.updated_at
	AND EXISTS (
		SELECT 1 FROM saved_packages p JOIN entity_sources s ON s.id = p.source_id
		JOIN legacy_credential_migration_outcomes o ON o.org_id = m.org_id
			AND o.package_id = m.package_id AND o.need_key = m.need_key
		WHERE p.id = m.package_id AND p.user_id = m.org_id AND p.deleted_at IS NULL
			AND s.user_id = p.user_id AND s.entity_id = p.id AND s.deleted_at IS NULL
			AND s.serving_commit = '334f493a2f5e95420d6a4cb7e8af431932c4432f'
			AND s.previous_serving_commit = '6519f800491f5cda79ab88da30ed934989690e9a'
			AND o.commit_sha = s.previous_serving_commit
			AND json_extract(o.details_json, '$.outcome') = 'bound'
	);

DELETE FROM grandfathered_mapping_rollback
WHERE package_id = '90e01fe2-016a-4963-b91c-d733fd30ef03'
	AND revision = '6519f800491f5cda79ab88da30ed934989690e9a'
	AND EXISTS (
		SELECT 1 FROM credential_mappings m JOIN saved_packages p ON p.id = m.package_id
		JOIN entity_sources s ON s.id = p.source_id
		WHERE m.id = grandfathered_mapping_rollback.id AND m.need_key = 'NOTION_AD_TRACKER_API_KEY'
			AND p.user_id = m.org_id AND p.deleted_at IS NULL
			AND s.user_id = p.user_id AND s.entity_id = p.id AND s.deleted_at IS NULL
			AND s.serving_commit = '334f493a2f5e95420d6a4cb7e8af431932c4432f'
			AND s.previous_serving_commit = '6519f800491f5cda79ab88da30ed934989690e9a'
	);
