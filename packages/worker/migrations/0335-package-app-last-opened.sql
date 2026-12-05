-- When each person last opened each app in an org. Written best effort on
-- app launch; the Overview Apps rail orders by it. Reads join the package and
-- require it to still belong to `org_id`, so a moved package never matches.
CREATE TABLE package_app_last_opened (
	package_id TEXT NOT NULL REFERENCES saved_packages(id) ON DELETE CASCADE,
	org_id TEXT NOT NULL,
	person_id TEXT NOT NULL,
	opened_at TEXT NOT NULL,
	PRIMARY KEY (package_id, org_id, person_id)
);

CREATE INDEX package_app_last_opened_rail
	ON package_app_last_opened (org_id, person_id, opened_at);
