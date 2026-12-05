CREATE TABLE unified_permission_coverage (
	org_id TEXT PRIMARY KEY NOT NULL,
	verified_at TEXT NOT NULL,
	verified_epoch INTEGER NOT NULL,
	activated_at TEXT,
	CHECK (activated_at IS NULL OR activated_at >= verified_at)
);

CREATE TRIGGER activate_unified_permission_coverage
AFTER UPDATE OF activated_at ON unified_permission_coverage
WHEN OLD.activated_at IS NULL AND NEW.activated_at IS NOT NULL
BEGIN
	UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = NEW.org_id;
END;
