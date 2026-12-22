CREATE INDEX idx_org_audit_credential_mapping_history
	ON org_audit_events (org_id, resource_id)
	WHERE resource_type = 'package' AND action = 'credential.mapping.update';

CREATE INDEX idx_org_audit_credential_policy_history
	ON org_audit_events (org_id, resource_id, action)
	WHERE result = 'success' AND resource_type IN ('credential', 'secret', 'integration');
