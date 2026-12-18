-- NULL identifies completed deliveries, including every pre-existing row.
ALTER TABLE stripe_webhook_events ADD COLUMN processing_id TEXT;
