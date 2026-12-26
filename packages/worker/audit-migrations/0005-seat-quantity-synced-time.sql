-- Serves the admin seat quantity report (billing/seat-quantity-report.ts).
-- The build reads the whole table once. IF NOT EXISTS lets an operator build
-- it ahead of a deploy, so that the deploy only records the migration.
CREATE INDEX IF NOT EXISTS idx_org_audit_seat_quantity_synced_time
	ON org_audit_events(created_at)
	WHERE action = 'billing_seat_quantity_synced';
