CREATE INDEX idx_org_audit_seat_quantity_synced_time
	ON org_audit_events(created_at)
	WHERE action = 'billing_seat_quantity_synced';
