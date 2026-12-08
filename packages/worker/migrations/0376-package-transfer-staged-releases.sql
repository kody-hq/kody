CREATE TABLE package_transfer_staged_releases (
	repo_id TEXT NOT NULL,
	ref TEXT NOT NULL,
	source_id TEXT NOT NULL,
	branch TEXT NOT NULL,
	old_commit TEXT NOT NULL,
	staged_commit TEXT NOT NULL,
	expires_at INTEGER NOT NULL,
	transfer_id TEXT,
	state TEXT NOT NULL DEFAULT 'staged' CHECK (state IN ('staged', 'pending', 'reconciled', 'parked')),
	reason TEXT,
	PRIMARY KEY (repo_id, ref)
);

CREATE INDEX package_transfer_staged_releases_expiry
	ON package_transfer_staged_releases (state, expires_at);
CREATE INDEX package_transfer_staged_releases_transfer
	ON package_transfer_staged_releases (transfer_id, state);
