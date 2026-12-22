CREATE TABLE credential_mapping_removals (
	org_id TEXT NOT NULL,
	package_id TEXT NOT NULL,
	need_key TEXT NOT NULL,
	PRIMARY KEY (org_id, package_id, need_key)
);

CREATE TRIGGER credential_mapping_record_removal
AFTER DELETE ON credential_mappings
BEGIN
	INSERT INTO credential_mapping_removals (org_id, package_id, need_key)
	VALUES (OLD.org_id, OLD.package_id, OLD.need_key)
	ON CONFLICT DO NOTHING;
END;
