-- Package security audits gain a graded rubric. Each new row stores the
-- per-criterion grades (`grades_json`), the server rubric version, and audit
-- metadata. Self-reported metadata the agent could not say is `unknown`.
--
-- The overall verdict becomes `pass`, `fix_first`, or `do_not_approve`,
-- computed by the server from the grades. Legacy `concerns` rows become
-- `fix_first`. Legacy rows keep a NULL `rubric_version` and `grades_json`:
-- they predate the rubric, still count as audited for their exact commit and
-- fingerprint, and are never given invented grades.
--
-- SQLite cannot alter a CHECK constraint, so this rebuilds the table.
CREATE TABLE package_security_audits_next (
	id TEXT PRIMARY KEY NOT NULL,
	package_id TEXT NOT NULL,
	owner_user_id TEXT NOT NULL,
	published_commit TEXT NOT NULL,
	fingerprint TEXT NOT NULL,
	verdict TEXT NOT NULL CHECK (verdict IN ('pass', 'fix_first', 'do_not_approve')),
	summary TEXT NOT NULL,
	auditor_label TEXT,
	rubric_version TEXT,
	grades_json TEXT,
	package_version TEXT NOT NULL DEFAULT 'unknown',
	model TEXT NOT NULL DEFAULT 'unknown',
	harness_name TEXT NOT NULL DEFAULT 'unknown',
	harness_version TEXT NOT NULL DEFAULT 'unknown',
	source_coverage TEXT NOT NULL DEFAULT 'unknown'
		CHECK (source_coverage IN ('full_source', 'partial', 'minified', 'unknown')),
	reviewer_actor TEXT NOT NULL DEFAULT 'unknown'
		CHECK (reviewer_actor IN ('user', 'agent', 'unknown')),
	request_source TEXT NOT NULL DEFAULT 'unknown'
		CHECK (request_source IN ('mcp', 'api', 'web', 'unknown')),
	started_at TEXT NOT NULL DEFAULT 'unknown',
	recorded_by_user_id TEXT NOT NULL,
	recorded_at TEXT NOT NULL,
	created_at TEXT NOT NULL,
	FOREIGN KEY (package_id) REFERENCES saved_packages(id) ON DELETE CASCADE
);

INSERT INTO package_security_audits_next (
	id, package_id, owner_user_id, published_commit, fingerprint, verdict,
	summary, auditor_label, recorded_by_user_id, recorded_at, created_at
)
SELECT
	id, package_id, owner_user_id, published_commit, fingerprint,
	CASE verdict WHEN 'pass' THEN 'pass' ELSE 'fix_first' END,
	summary, auditor_label, recorded_by_user_id, recorded_at, created_at
FROM package_security_audits;

DROP TABLE package_security_audits;

ALTER TABLE package_security_audits_next RENAME TO package_security_audits;

CREATE INDEX package_security_audits_package_version_idx
	ON package_security_audits (package_id, published_commit, fingerprint);

CREATE INDEX package_security_audits_owner_user_id_idx
	ON package_security_audits (owner_user_id);
