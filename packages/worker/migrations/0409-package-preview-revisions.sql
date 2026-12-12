ALTER TABLE package_previews ADD COLUMN artifact_key TEXT;
ALTER TABLE package_previews ADD COLUMN storage_generation TEXT;
ALTER TABLE package_preview_storage ADD COLUMN storage_generation TEXT;

CREATE TABLE package_preview_revisions (
	preview_id TEXT NOT NULL REFERENCES package_previews(id) ON DELETE CASCADE,
	artifact_key TEXT NOT NULL,
	PRIMARY KEY (preview_id, artifact_key)
);
