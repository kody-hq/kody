CREATE INDEX idx_org_audit_package_mapping_history
	ON org_audit_events (org_id, resource_id)
	WHERE action = 'credential.mapping.update' AND resource_type = 'package';
