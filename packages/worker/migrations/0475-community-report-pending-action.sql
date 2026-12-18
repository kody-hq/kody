-- Keep a retryable report open while its listing and KV changes are in flight.
ALTER TABLE community_reports ADD COLUMN pending_action TEXT
	CHECK (pending_action IS NULL OR (
		status = 'open' AND pending_action IN ('delist', 'delete')
	));
