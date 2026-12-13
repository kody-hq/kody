-- One open report per reporter per listing, so repeat reports cannot flood
-- the moderation queue. Keep each pair's earliest open report and dismiss the
-- later duplicates before adding the partial unique index.
UPDATE community_reports
SET
	status = 'dismissed',
	resolution_note = 'Duplicate of an earlier open report from the same reporter.',
	resolved_at = CURRENT_TIMESTAMP,
	updated_at = CURRENT_TIMESTAMP
WHERE status = 'open'
	AND EXISTS (
		SELECT 1
		FROM community_reports AS earlier
		WHERE earlier.status = 'open'
			AND earlier.listing_id = community_reports.listing_id
			AND earlier.reporter_user_id = community_reports.reporter_user_id
			AND (
				earlier.created_at < community_reports.created_at
				OR (
					earlier.created_at = community_reports.created_at
					AND earlier.id < community_reports.id
				)
			)
	);

CREATE UNIQUE INDEX idx_community_reports_open_listing_reporter
ON community_reports(listing_id, reporter_user_id)
WHERE status = 'open';
