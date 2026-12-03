CREATE TABLE package_app_served_commits (
	package_id TEXT NOT NULL REFERENCES saved_packages(id) ON DELETE CASCADE,
	owner_user_id TEXT NOT NULL,
	published_commit TEXT NOT NULL,
	internet_visible INTEGER NOT NULL CHECK (internet_visible IN (0, 1)),
	served_at TEXT NOT NULL,
	PRIMARY KEY (package_id, published_commit, internet_visible)
);

CREATE INDEX package_app_served_commits_recency
	ON package_app_served_commits (package_id, served_at);

CREATE TRIGGER package_app_clear_served_commits_on_owner_change
AFTER UPDATE OF user_id ON saved_packages
WHEN OLD.user_id != NEW.user_id
BEGIN
	DELETE FROM package_app_served_commits WHERE package_id = NEW.id;
END;

CREATE TRIGGER package_app_served_commits_prune
AFTER INSERT ON package_app_served_commits
BEGIN
	DELETE FROM package_app_served_commits
	WHERE rowid IN (
		SELECT rowid FROM package_app_served_commits
		WHERE package_id = NEW.package_id
		ORDER BY served_at DESC, rowid DESC
		LIMIT -1 OFFSET 20
	);
END;

-- The published pointer is effective until a serving pointer exists.
CREATE TRIGGER package_app_record_serving_commit
AFTER UPDATE OF serving_commit, published_commit ON entity_sources
WHEN NEW.entity_kind = 'package' AND NEW.deleted_at IS NULL
	AND COALESCE(NEW.serving_commit, NEW.published_commit) IS NOT NULL
	AND COALESCE(NEW.serving_commit, NEW.published_commit)
		IS NOT COALESCE(OLD.serving_commit, OLD.published_commit)
BEGIN
	INSERT INTO package_app_served_commits
		(package_id, owner_user_id, published_commit, internet_visible, served_at)
	SELECT package.id, package.user_id, COALESCE(NEW.serving_commit, NEW.published_commit),
		package.is_internet_visible, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	FROM saved_packages AS package
	WHERE package.id = NEW.entity_id AND package.source_id = NEW.id
		AND package.user_id = NEW.user_id AND package.has_app = 1 AND package.deleted_at IS NULL
		AND (package.is_internet_visible = 0 OR EXISTS (
			SELECT 1 FROM package_capability_approvals AS approval
			WHERE approval.package_id = package.id AND approval.owner_user_id = package.user_id
				AND approval.published_commit = COALESCE(NEW.serving_commit, NEW.published_commit)
		))
	ON CONFLICT (package_id, published_commit, internet_visible)
	DO UPDATE SET served_at = excluded.served_at;
END;

-- Saving a new package can create its app projection after the source publishes.
CREATE TRIGGER package_app_record_first_projection
AFTER INSERT ON saved_packages
WHEN NEW.has_app = 1 AND NEW.deleted_at IS NULL
BEGIN
	INSERT INTO package_app_served_commits
		(package_id, owner_user_id, published_commit, internet_visible, served_at)
	SELECT NEW.id, NEW.user_id, COALESCE(source.serving_commit, source.published_commit),
		NEW.is_internet_visible, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	FROM entity_sources AS source
	WHERE source.id = NEW.source_id AND source.entity_kind = 'package'
		AND source.entity_id = NEW.id AND source.user_id = NEW.user_id AND source.deleted_at IS NULL
		AND COALESCE(source.serving_commit, source.published_commit) IS NOT NULL
		AND (NEW.is_internet_visible = 0 OR EXISTS (
			SELECT 1 FROM package_capability_approvals AS approval
			WHERE approval.package_id = NEW.id AND approval.owner_user_id = NEW.user_id
				AND approval.published_commit = COALESCE(source.serving_commit, source.published_commit)
		))
	ON CONFLICT (package_id, published_commit, internet_visible)
	DO UPDATE SET served_at = excluded.served_at;
END;

CREATE TRIGGER package_app_record_new_audience
AFTER UPDATE OF is_internet_visible, has_app ON saved_packages
WHEN NEW.has_app = 1 AND NEW.deleted_at IS NULL
	AND (OLD.has_app = 0 OR (OLD.is_internet_visible = 0 AND NEW.is_internet_visible = 1))
BEGIN
	INSERT INTO package_app_served_commits
		(package_id, owner_user_id, published_commit, internet_visible, served_at)
	SELECT NEW.id, NEW.user_id, COALESCE(source.serving_commit, source.published_commit),
		NEW.is_internet_visible, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	FROM entity_sources AS source
	WHERE source.id = NEW.source_id AND source.entity_kind = 'package'
		AND source.entity_id = NEW.id AND source.user_id = NEW.user_id AND source.deleted_at IS NULL
		AND COALESCE(source.serving_commit, source.published_commit) IS NOT NULL
		AND (NEW.is_internet_visible = 0 OR EXISTS (
			SELECT 1 FROM package_capability_approvals AS approval
			WHERE approval.package_id = NEW.id AND approval.owner_user_id = NEW.user_id
				AND approval.published_commit = COALESCE(source.serving_commit, source.published_commit)
		))
	ON CONFLICT (package_id, published_commit, internet_visible)
	DO UPDATE SET served_at = excluded.served_at;
END;
