-- Requires: the Worker from 0305's PR (#5658) is live in production, so
-- nothing writes the What's New names. 0305's triggers mirrored every user
-- and outbox write; only send rows and keys need a last copy.

DROP TRIGGER IF EXISTS users_whats_new_opt_in_mirror_update;
DROP TRIGGER IF EXISTS users_whats_new_opt_in_mirror_insert;
DROP TRIGGER IF EXISTS whats_new_consent_outbox_mirror_insert;
DROP TRIGGER IF EXISTS whats_new_consent_outbox_mirror_delete;
DROP TRIGGER IF EXISTS system_email_sends_whats_new_kind;
DROP TRIGGER IF EXISTS system_email_send_keys_whats_new_outcome;

UPDATE system_email_sends SET kind = 'marketing' WHERE kind = 'whats_new';
UPDATE system_email_sends SET kind = 'marketing_confirm' WHERE kind = 'whats_new_confirm';

INSERT OR IGNORE INTO system_email_send_keys (kind, idempotency_key, recipient, state, sender, provider_message_id, created_at, updated_at)
SELECT 'marketing', idempotency_key, recipient, state, sender, provider_message_id, created_at, updated_at
FROM system_email_send_keys
WHERE kind = 'whats_new';
DELETE FROM system_email_send_keys WHERE kind = 'whats_new';

-- Rows left here were copied by 0305 and delivered from the marketing outbox.
DROP TABLE whats_new_consent_outbox;

ALTER TABLE users DROP COLUMN whats_new_email_opt_in_source;
ALTER TABLE users DROP COLUMN whats_new_email_opt_in_updated_at;
ALTER TABLE users DROP COLUMN whats_new_email_opt_in;
