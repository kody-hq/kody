-- Rebuild platform_feedback to add in_progress to the status CHECK constraint.
CREATE TABLE platform_feedback__with_in_progress (
	id TEXT PRIMARY KEY NOT NULL,
	submitter_user_id TEXT NOT NULL,
	category TEXT NOT NULL CHECK (
		category IN ('friction', 'bug', 'experience', 'suggestion', 'cancellation', 'other')
	),
	summary TEXT NOT NULL CHECK (
		length(summary) BETWEEN 1 AND 200
	),
	details TEXT NOT NULL CHECK (
		length(details) BETWEEN 1 AND 8000
	),
	status TEXT NOT NULL DEFAULT 'open' CHECK (
		status IN ('open', 'triaged', 'in_progress', 'resolved', 'dismissed')
	),
	reviewed_by_user_id TEXT,
	reviewed_at TEXT,
	admin_note TEXT CHECK (
		admin_note IS NULL OR length(admin_note) <= 2000
	),
	resolution_note TEXT CHECK (
		resolution_note IS NULL OR length(resolution_note) <= 2000
	),
	resolution_pr_urls TEXT CHECK (
		resolution_pr_urls IS NULL OR length(resolution_pr_urls) <= 12000
	),
	resolution_history TEXT CHECK (
		resolution_history IS NULL OR length(resolution_history) <= 200000
	),
	reopen_history TEXT CHECK (
		reopen_history IS NULL OR length(reopen_history) <= 200000
	),
	acknowledgement_message_id TEXT CHECK (
		acknowledgement_message_id IS NULL OR (
			length(acknowledgement_message_id) BETWEEN 3 AND 998
		)
	),
	revision INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	submitter_username TEXT NOT NULL,
	submitter_email TEXT NOT NULL
);

INSERT INTO platform_feedback__with_in_progress (
	id,
	submitter_user_id,
	category,
	summary,
	details,
	status,
	reviewed_by_user_id,
	reviewed_at,
	admin_note,
	resolution_note,
	resolution_pr_urls,
	resolution_history,
	reopen_history,
	acknowledgement_message_id,
	revision,
	created_at,
	updated_at,
	submitter_username,
	submitter_email
)
SELECT
	id,
	submitter_user_id,
	category,
	summary,
	details,
	status,
	reviewed_by_user_id,
	reviewed_at,
	admin_note,
	resolution_note,
	resolution_pr_urls,
	resolution_history,
	reopen_history,
	acknowledgement_message_id,
	revision,
	created_at,
	updated_at,
	submitter_username,
	submitter_email
FROM platform_feedback;

DROP TABLE platform_feedback;

ALTER TABLE platform_feedback__with_in_progress RENAME TO platform_feedback;

CREATE INDEX idx_platform_feedback_created_at_id
ON platform_feedback(created_at DESC, id DESC);

CREATE INDEX idx_platform_feedback_status_created_at_id
ON platform_feedback(status, created_at DESC, id DESC);

CREATE INDEX idx_platform_feedback_category_created_at_id
ON platform_feedback(category, created_at DESC, id DESC);

CREATE INDEX idx_platform_feedback_reviewer
ON platform_feedback(reviewed_by_user_id);

CREATE INDEX idx_platform_feedback_submitter_status
ON platform_feedback(submitter_user_id, status);

CREATE INDEX idx_platform_feedback_submitter_created_at
ON platform_feedback(submitter_user_id, created_at);

CREATE INDEX idx_platform_feedback_terminal_updated_at_id
ON platform_feedback(updated_at, id)
WHERE status IN ('resolved', 'dismissed');

CREATE INDEX idx_platform_feedback_submitter_created_at_id
ON platform_feedback(submitter_user_id, created_at DESC, id DESC);
