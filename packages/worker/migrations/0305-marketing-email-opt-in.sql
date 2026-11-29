-- The What's New-only consent becomes the general marketing email opt-in
-- (off by default). Copy every account choice, the undelivered consent
-- outbox, and the send ledger so nobody's choice or a campaign's idempotency
-- is lost.
--
-- Migrations apply before the Worker upload, so the previous Worker still
-- writes the old columns, outbox, and send kinds for a few minutes. The
-- triggers below mirror those writes onto the new names. A follow-up
-- migration drops the triggers, old columns, old table, and old send keys.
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

CREATE TRIGGER users_whats_new_opt_in_mirror_update
AFTER UPDATE OF whats_new_email_opt_in, whats_new_email_opt_in_updated_at, whats_new_email_opt_in_source ON users
BEGIN
	UPDATE users
	SET marketing_email_opt_in = NEW.whats_new_email_opt_in,
		marketing_email_opt_in_updated_at = NEW.whats_new_email_opt_in_updated_at,
		marketing_email_opt_in_source = NEW.whats_new_email_opt_in_source
	WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER users_whats_new_opt_in_mirror_insert
AFTER INSERT ON users
WHEN NEW.whats_new_email_opt_in_updated_at IS NOT NULL OR NEW.whats_new_email_opt_in = 1
BEGIN
	UPDATE users
	SET marketing_email_opt_in = NEW.whats_new_email_opt_in,
		marketing_email_opt_in_updated_at = NEW.whats_new_email_opt_in_updated_at,
		marketing_email_opt_in_source = NEW.whats_new_email_opt_in_source
	WHERE rowid = NEW.rowid;
END;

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

CREATE TRIGGER whats_new_consent_outbox_mirror_insert
AFTER INSERT ON whats_new_consent_outbox
BEGIN
	INSERT OR IGNORE INTO marketing_consent_outbox (id, recipient_id, opted_in, source, occurred_at, attempts, created_at)
	VALUES (NEW.id, NEW.recipient_id, NEW.opted_in, NEW.source, NEW.occurred_at, NEW.attempts, NEW.created_at);
END;

-- The previous Worker delivered this row on the old topic: do not send it twice.
CREATE TRIGGER whats_new_consent_outbox_mirror_delete
AFTER DELETE ON whats_new_consent_outbox
BEGIN
	DELETE FROM marketing_consent_outbox WHERE id = OLD.id;
END;

UPDATE system_email_sends SET kind = 'marketing' WHERE kind = 'whats_new';
UPDATE system_email_sends SET kind = 'marketing_confirm' WHERE kind = 'whats_new_confirm';

CREATE TRIGGER system_email_sends_whats_new_kind
AFTER INSERT ON system_email_sends
WHEN NEW.kind IN ('whats_new', 'whats_new_confirm')
BEGIN
	UPDATE system_email_sends
	SET kind = CASE NEW.kind WHEN 'whats_new' THEN 'marketing' ELSE 'marketing_confirm' END
	WHERE rowid = NEW.rowid;
END;

-- Keys are copied, not renamed: the previous Worker looks its own keys up by
-- the old kind, and a missing key would send a retried campaign email again.
INSERT INTO system_email_send_keys (kind, idempotency_key, recipient, state, sender, provider_message_id, created_at, updated_at)
SELECT 'marketing', idempotency_key, recipient, state, sender, provider_message_id, created_at, updated_at
FROM system_email_send_keys
WHERE kind = 'whats_new';

CREATE TRIGGER system_email_send_keys_whats_new_mirror_insert
AFTER INSERT ON system_email_send_keys
WHEN NEW.kind = 'whats_new'
BEGIN
	INSERT OR REPLACE INTO system_email_send_keys (kind, idempotency_key, recipient, state, sender, provider_message_id, created_at, updated_at)
	VALUES ('marketing', NEW.idempotency_key, NEW.recipient, NEW.state, NEW.sender, NEW.provider_message_id, NEW.created_at, NEW.updated_at);
END;

CREATE TRIGGER system_email_send_keys_whats_new_mirror_update
AFTER UPDATE ON system_email_send_keys
WHEN NEW.kind = 'whats_new'
BEGIN
	INSERT OR REPLACE INTO system_email_send_keys (kind, idempotency_key, recipient, state, sender, provider_message_id, created_at, updated_at)
	VALUES ('marketing', NEW.idempotency_key, NEW.recipient, NEW.state, NEW.sender, NEW.provider_message_id, NEW.created_at, NEW.updated_at);
END;
