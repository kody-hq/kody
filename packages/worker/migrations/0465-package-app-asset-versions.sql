CREATE TABLE package_app_asset_versions (
  source_id TEXT NOT NULL,
  package_id TEXT NOT NULL,
  published_commit TEXT NOT NULL,
  touched_at INTEGER NOT NULL,
  deleting INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (source_id, published_commit)
);

CREATE INDEX package_app_asset_versions_retention ON package_app_asset_versions(touched_at);
