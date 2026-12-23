CREATE TABLE credential_mapping_repair_generations (
	org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
	package_id TEXT NOT NULL,
	event_id TEXT NOT NULL,
	PRIMARY KEY (org_id, package_id)
);

CREATE TRIGGER credential_mapping_repair_generation_enqueue
AFTER INSERT ON org_audit_outbox
WHEN CASE WHEN json_valid(NEW.payload_json) THEN
	json_extract(NEW.payload_json, '$.action') = 'credential.mapping.update'
	AND json_extract(NEW.payload_json, '$.resourceType') = 'package'
	AND json_type(NEW.payload_json, '$.resourceId') = 'text'
	AND EXISTS (SELECT 1 FROM orgs WHERE id = NEW.org_id)
END
BEGIN
	INSERT INTO credential_mapping_repair_generations (org_id, package_id, event_id)
	VALUES (NEW.org_id, json_extract(NEW.payload_json, '$.resourceId'), NEW.id)
	ON CONFLICT DO UPDATE SET event_id = excluded.event_id;
END;
