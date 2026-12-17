CREATE TABLE IF NOT EXISTS org_transfer_published_bundle_keys (
	source_id TEXT NOT NULL REFERENCES entity_sources (id) ON DELETE CASCADE,
	kv_key TEXT NOT NULL,
	PRIMARY KEY (source_id, kv_key)
);

INSERT INTO org_transfer_published_bundle_keys (source_id, kv_key)
SELECT artifact.source_id, artifact.kv_key
FROM published_bundle_artifacts AS artifact
INNER JOIN entity_sources AS source ON source.id = artifact.source_id
WHERE artifact.kv_key GLOB 'org-transfer-artifacts:*'
ON CONFLICT (source_id, kv_key) DO NOTHING;
