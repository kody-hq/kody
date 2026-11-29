-- Finish 0305: the Worker that writes only the marketing names is live, so
-- drop the cutover triggers and the old What's New columns, outbox, and send
-- keys. The triggers already mirrored every write the previous Worker made;
-- the statements below only catch rows they could not reach.

DROP TRIGGER IF EXISTS users_whats_new_opt_in_mirror_update;
DROP TRIGGER IF EXISTS users_whats_new_opt_in_mirror_insert;
DROP TRIGGER IF EXISTS whats_new_consent_outbox_mirror_insert;
DROP TRIGGER IF EXISTS whats_new_consent_outbox_mirror_delete;
DROP TRIGGER IF EXISTS system_email_sends_whats_new_kind;
DROP TRIGGER IF EXISTS system_email_send_keys_whats_new_outcome;

UPDATE users
SET marketing_email_opt_in = whats_new_email_opt_in,
	marketing_email_opt_in_updated_at = whats_new_email_opt_in_updated_at,
	marketing_email_opt_in_source = whats_new_email_opt_in_source
WHERE whats_new_email_opt_in_updated_at IS NOT NULL
	AND (marketing_email_opt_in_updated_at IS NULL
		OR whats_new_email_opt_in_updated_at > marketing_email_opt_in_updated_at);

INSERT OR IGNORE INTO marketing_consent_outbox (id, recipient_id, opted_in, source, occurred_at, attempts, created_at)
SELECT id, recipient_id, opted_in, source, occurred_at, attempts, created_at
FROM whats_new_consent_outbox
ORDER BY rowid;

UPDATE system_email_sends SET kind = 'marketing' WHERE kind = 'whats_new';
UPDATE system_email_sends SET kind = 'marketing_confirm' WHERE kind = 'whats_new_confirm';

INSERT OR IGNORE INTO system_email_send_keys (kind, idempotency_key, recipient, state, sender, provider_message_id, created_at, updated_at)
SELECT 'marketing', idempotency_key, recipient, state, sender, provider_message_id, created_at, updated_at
FROM system_email_send_keys
WHERE kind = 'whats_new';
DELETE FROM system_email_send_keys WHERE kind = 'whats_new';

DROP TABLE whats_new_consent_outbox;

ALTER TABLE users DROP COLUMN whats_new_email_opt_in_source;
ALTER TABLE users DROP COLUMN whats_new_email_opt_in_updated_at;
ALTER TABLE users DROP COLUMN whats_new_email_opt_in;
