ALTER TABLE package_previews ADD COLUMN grant_review_status TEXT
	CHECK (grant_review_status IN ('pending', 'approved', 'rejected'));
ALTER TABLE package_previews ADD COLUMN grant_review_json TEXT
	CHECK (grant_review_json IS NULL OR json_valid(grant_review_json));
ALTER TABLE package_previews ADD COLUMN grant_reviewed_by TEXT;
ALTER TABLE package_previews ADD COLUMN grant_reviewed_at TEXT;
ALTER TABLE package_previews ADD COLUMN preview_profile_id TEXT;
