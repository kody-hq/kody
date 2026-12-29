-- A sign-out can already be in flight when another tab prepares a device
-- sign-in. Keep that tab's group reachable from the original reservation.
CREATE TABLE account_device_sign_out_links (
	reservation_id TEXT NOT NULL,
	browser_id TEXT NOT NULL,
	expires_at INTEGER NOT NULL,
	PRIMARY KEY (reservation_id, browser_id)
) WITHOUT ROWID;
CREATE INDEX account_device_sign_out_links_expiry
	ON account_device_sign_out_links (expires_at);
