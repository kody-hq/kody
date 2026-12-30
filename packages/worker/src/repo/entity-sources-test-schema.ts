/**
 * Current `entity_sources` table. Test-local
 * schemas use this instead of their own copy, so a column change is one
 * edit here. `entity-sources-test-schema.node.test.ts` fails when it drifts
 * from the migrations.
 */
export const entitySourcesTableSql = `CREATE TABLE IF NOT EXISTS entity_sources (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	entity_kind TEXT NOT NULL,
	entity_id TEXT NOT NULL,
	repo_id TEXT NOT NULL,
	published_commit TEXT,
	indexed_commit TEXT,
	manifest_path TEXT NOT NULL DEFAULT 'kody.json',
	source_root TEXT NOT NULL DEFAULT '/',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	last_external_check_at TEXT,
	external_check_until TEXT,
	deleted_at TEXT,
	deleting_at TEXT,
	serving_commit TEXT,
	external_check_failed_commit TEXT,
	external_check_failed_at TEXT,
	held_commit TEXT,
	publish_attempt_seq INTEGER NOT NULL DEFAULT 0,
	published_attempt INTEGER NOT NULL DEFAULT 0,
	requires_explicit_first_publish INTEGER NOT NULL DEFAULT 0,
	assets_manifest_digest TEXT,
	pending_assets_digest TEXT,
	previous_serving_commit TEXT
)`

/**
 * Empty stand-in for the view of artifacts republished by org transfers,
 * which source row reads look at. For schemas that hold no transfers.
 */
export const emptyArtifactPublicationsViewSql = `CREATE VIEW IF NOT EXISTS committed_org_transfer_artifact_publications AS
	SELECT NULL AS source_id, NULL AS published_commit, NULL AS transfer_id WHERE 0`

/** Both of the above: what a source row read needs. */
export const entitySourceReadsSql = `${entitySourcesTableSql};
${emptyArtifactPublicationsViewSql}`
