CREATE TRIGGER package_app_record_current_approval
AFTER INSERT ON package_capability_approvals
BEGIN
	INSERT INTO package_app_served_commits
		(package_id, owner_user_id, published_commit, internet_visible, served_at)
	SELECT package.id, package.user_id, NEW.published_commit, 1,
		strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	FROM saved_packages AS package
	JOIN entity_sources AS source ON source.id = package.source_id
	WHERE package.id = NEW.package_id AND package.user_id = NEW.owner_user_id
		AND package.has_app = 1 AND package.is_internet_visible = 1 AND package.deleted_at IS NULL
		AND source.entity_kind = 'package' AND source.entity_id = package.id
		AND source.user_id = package.user_id AND source.deleted_at IS NULL
		AND source.published_commit IS NOT NULL
		AND NEW.published_commit = COALESCE(source.serving_commit, source.published_commit)
	ON CONFLICT (package_id, published_commit, internet_visible) DO NOTHING;
END;
