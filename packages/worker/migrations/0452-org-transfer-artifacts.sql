CREATE TABLE org_transfer_artifact_plans (
	transfer_id TEXT NOT NULL REFERENCES org_transfer_staging (transfer_id),
	source_id TEXT NOT NULL,
	plan_json TEXT NOT NULL,
	PRIMARY KEY (transfer_id, source_id)
);

CREATE TABLE org_transfer_artifact_batches (
	transfer_id TEXT NOT NULL,
	source_id TEXT NOT NULL,
	batch_index INTEGER NOT NULL,
	rows_json TEXT NOT NULL,
	PRIMARY KEY (transfer_id, source_id, batch_index),
	FOREIGN KEY (transfer_id, source_id)
		REFERENCES org_transfer_artifact_plans (transfer_id, source_id)
);

CREATE TABLE org_transfer_artifact_publications (
	source_id TEXT NOT NULL,
	published_commit TEXT NOT NULL,
	transfer_id TEXT NOT NULL REFERENCES org_transfer_staging (transfer_id),
	PRIMARY KEY (source_id, published_commit)
);

CREATE TABLE org_transfer_published_bundle_keys (
	source_id TEXT NOT NULL REFERENCES entity_sources (id) ON DELETE CASCADE,
	kv_key TEXT NOT NULL,
	PRIMARY KEY (source_id, kv_key)
);

CREATE VIEW committed_org_transfer_artifact_publications AS
	SELECT p.source_id, p.published_commit, p.transfer_id
	FROM org_transfer_artifact_publications p
	INNER JOIN org_transfer_staging t ON t.transfer_id = p.transfer_id
	WHERE t.state = 'committed';
