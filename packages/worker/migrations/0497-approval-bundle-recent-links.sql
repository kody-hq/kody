-- Waiting pages through one person's recent approval requests in this order.
CREATE INDEX approval_bundles_recent_links_idx
	ON approval_bundles (org_id, person_user_id, created_at DESC, id DESC);
