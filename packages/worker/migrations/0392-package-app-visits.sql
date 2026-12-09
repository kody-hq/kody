CREATE TABLE package_app_visits (
	nonce TEXT PRIMARY KEY,
	live_until INTEGER NOT NULL
);

CREATE INDEX package_app_visits_live_until ON package_app_visits(live_until);
