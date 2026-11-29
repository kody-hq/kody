-- The What's New-only consent becomes the general marketing email opt-in
-- (off by default). Copy every account choice, the undelivered consent
-- outbox, and the send ledger kinds so nobody's choice or a campaign's
-- idempotency is lost. The old columns and table stay until a follow-up
-- migration reconciles writes made between this apply and the Worker deploy,
-- then drops them.
ALTER TABLE users ADD COLUMN marketing_email_opt_in INTEGER NOT NULL DEFAULT 0
	CHECK (marketing_email_opt_in IN (0, 1));
ALTER TABLE users ADD COLUMN marketing_email_opt_in_updated_at TEXT;
ALTER TABLE users ADD COLUMN marketing_email_opt_in_source TEXT
	CHECK (marketing_email_opt_in_source IN ('signup', 'settings', 'email_link', 'admin'));

UPDATE users
SET marketing_email_opt_in = whats_new_email_opt_in,
	marketing_email_opt_in_updated_at = whats_new_email_opt_in_updated_at,
	marketing_email_opt_in_source = whats_new_email_opt_in_source
WHERE whats_new_email_opt_in_updated_at IS NOT NULL OR whats_new_email_opt_in = 1;

CREATE TABLE marketing_consent_outbox (
	id TEXT PRIMARY KEY,
	recipient_id TEXT NOT NULL,
	opted_in INTEGER CHECK (opted_in IN (0, 1)),
	source TEXT,
	occurred_at TEXT NOT NULL,
	attempts INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL
);

CREATE INDEX idx_marketing_consent_outbox_created_at
	ON marketing_consent_outbox(created_at);

INSERT INTO marketing_consent_outbox (id, recipient_id, opted_in, source, occurred_at, attempts, created_at)
SELECT id, recipient_id, opted_in, source, occurred_at, attempts, created_at
FROM whats_new_consent_outbox
ORDER BY rowid;

UPDATE system_email_sends SET kind = 'marketing' WHERE kind = 'whats_new';
UPDATE system_email_sends SET kind = 'marketing_confirm' WHERE kind = 'whats_new_confirm';
UPDATE system_email_send_keys SET kind = 'marketing' WHERE kind = 'whats_new';
