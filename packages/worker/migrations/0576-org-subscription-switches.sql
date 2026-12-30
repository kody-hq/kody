-- Only unconfirmed previews can be replaced. Keep every confirmed attempt
-- so a late cancellation webhook can always recover the original amount.
CREATE TABLE org_subscription_switches (
	org_id TEXT NOT NULL,
	quote_id TEXT PRIMARY KEY NOT NULL,
	requested_by_user_id TEXT NOT NULL,
	customer_id TEXT NOT NULL,
	subscription_id TEXT NOT NULL,
	invoice_id TEXT NOT NULL,
	source_digest TEXT NOT NULL,
	credit_cents INTEGER NOT NULL CHECK (credit_cents >= 0),
	quoted_at TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	cancellation_id TEXT UNIQUE,
	confirmed_at TEXT,
	completed_at TEXT
);

CREATE UNIQUE INDEX org_subscription_switch_preview
	ON org_subscription_switches (org_id) WHERE confirmed_at IS NULL;
CREATE UNIQUE INDEX org_subscription_switch_completed
	ON org_subscription_switches (subscription_id) WHERE completed_at IS NOT NULL;
CREATE INDEX org_subscription_switch_history
	ON org_subscription_switches (org_id, confirmed_at);
