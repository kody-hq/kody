-- Selected-package transfer between orgs (adminPackageTransfer). The package
-- id is stable; `@org/name` is a label. When a package moves to another org,
-- its old (org, slug) pair forwards to the package id here, so webhook URLs,
-- app hosts, git remotes, and listing links third parties hold keep working.
-- Like a GitHub repo transfer, the forward lasts until a package with that
-- slug is created in, or moved into, the old org; that drops the row and the
-- new package wins. A reverse transfer back to the same org and slug deletes
-- the row and gives the name back to the package.
CREATE TABLE package_owner_redirects (
	old_owner_id TEXT NOT NULL,
	old_slug TEXT NOT NULL,
	package_id TEXT NOT NULL,
	transfer_id TEXT NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY (old_owner_id, old_slug)
);

CREATE INDEX idx_package_owner_redirects_package_id
ON package_owner_redirects (package_id);

-- One row per applied selected-package transfer: the audit and undo record.
-- Names, ids, and counts only; never credential values.
CREATE TABLE package_transfers (
	id TEXT PRIMARY KEY NOT NULL,
	from_org_id TEXT NOT NULL,
	to_org_id TEXT NOT NULL,
	actor_user_id TEXT NOT NULL,
	package_ids_json TEXT NOT NULL,
	redirects_json TEXT NOT NULL,
	fingerprint TEXT NOT NULL,
	backup_key TEXT,
	created_at TEXT NOT NULL
);

CREATE INDEX idx_package_transfers_from_org ON package_transfers (from_org_id);
CREATE INDEX idx_package_transfers_to_org ON package_transfers (to_org_id);
