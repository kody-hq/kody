-- A partially delivered window must keep the same payload and delivery keys.
-- Buffer later pushes in one capped successor until the original succeeds.
-- Drain pending windows before rolling back the worker. Older workers cannot
-- preserve the successor, the original audience or per-follow completion.
ALTER TABLE follow_push_pending
	ADD COLUMN successor_json TEXT CHECK (successor_json IS NULL OR json_valid(successor_json));

-- Preserve the identity of a flush even before the next push arrives.
ALTER TABLE follow_push_pending
	ADD COLUMN delivery_started INTEGER NOT NULL DEFAULT 0 CHECK (delivery_started IN (0, 1));

-- Each successful ingress tags its audience write in the same D1 batch.
-- A null tag denotes an old worker's window, adopted on its first write.
ALTER TABLE follow_push_pending ADD COLUMN audience_id TEXT;
ALTER TABLE follow_push_pending ADD COLUMN delivery_owner TEXT;
ALTER TABLE follow_push_pending ADD COLUMN delivery_until INTEGER;
ALTER TABLE follow_push_pending ADD COLUMN delivery_name TEXT;

-- At most two small rows per live follow. The capped commit arrays stay on
-- the target. A follow joining mid-window sees only its own suffix.
CREATE TABLE follow_push_recipients (
	target_kind TEXT NOT NULL,
	target_id TEXT NOT NULL,
	window_started_at TEXT NOT NULL,
	follow_id TEXT NOT NULL REFERENCES follows(id) ON DELETE CASCADE,
	follow_revision TEXT NOT NULL,
	before_commit TEXT,
	after_commit TEXT,
	ref TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	total_commits_count INTEGER NOT NULL,
	retained_count INTEGER NOT NULL,
	delivery_failures INTEGER NOT NULL DEFAULT 0,
	outcome TEXT CHECK (outcome IN ('recent', 'zero_credits', 'done', 'failed')),
	FOREIGN KEY (target_kind, target_id) REFERENCES follow_push_pending(target_kind, target_id) ON DELETE CASCADE,
	PRIMARY KEY (target_kind, target_id, window_started_at, follow_id)
);
CREATE INDEX follow_push_recipients_follow_idx ON follow_push_recipients(follow_id);

-- Keep the first revision in an uninterrupted series of push-only edits.
-- A publication may have read any revision in that interval. A pause,
-- retarget or change to published delivery ends the interval.
ALTER TABLE follows ADD COLUMN published_since TEXT;
CREATE TRIGGER follow_preserve_published_revision
AFTER UPDATE OF updated_at ON follows
WHEN OLD.published_since IS NOT NULL OR OLD.pushed_enabled <> NEW.pushed_enabled
BEGIN
	UPDATE follows SET published_since = CASE
		WHEN OLD.status = 'active' AND NEW.status = 'active'
			AND OLD.published_enabled = 1 AND NEW.published_enabled = 1
			AND OLD.pushed_enabled <> NEW.pushed_enabled
			AND OLD.creator_user_id = NEW.creator_user_id AND OLD.creator_profile_id IS NEW.creator_profile_id
		THEN COALESCE(OLD.published_since, OLD.updated_at)
	END WHERE id = NEW.id;
END;

-- Changing only published delivery preserves both push windows, including
-- a push already being handled. Never reattach a paused or retargeted revision.
CREATE TRIGGER follow_push_preserve_enabled_audience
AFTER UPDATE OF published_enabled ON follows
WHEN OLD.status = 'active' AND NEW.status = 'active'
	AND OLD.pushed_enabled = 1 AND NEW.pushed_enabled = 1
	AND OLD.creator_user_id = NEW.creator_user_id AND OLD.creator_profile_id IS NEW.creator_profile_id
BEGIN
	UPDATE follow_push_recipients SET follow_revision = NEW.updated_at
	WHERE follow_id = OLD.id AND follow_revision = OLD.updated_at;
END;

-- Remove these compatibility triggers when all ingress and maintenance
-- workers stamp their writes and rollback to untagged writers is retired.
-- An older maintenance tick never removes recipients itself. Let the current
-- owner settle the window instead of cascading away unprocessed deliveries.
CREATE TRIGGER follow_push_protect_delivery
BEFORE DELETE ON follow_push_pending
WHEN OLD.delivery_started = 1 AND (OLD.successor_json IS NOT NULL OR EXISTS (
	SELECT 1 FROM follow_push_recipients
	WHERE target_kind = OLD.target_kind AND target_id = OLD.target_id
))
BEGIN
	SELECT RAISE(IGNORE);
END;

-- After an unsuccessful flush an older writer tries to append to the
-- expired window. Report a CAS miss so its bounded retry takes a fresh read.
CREATE TRIGGER follow_push_protect_frozen
BEFORE UPDATE OF window_started_at ON follow_push_pending
WHEN OLD.delivery_started = 1 AND NEW.audience_id IS OLD.audience_id
	AND NEW.window_started_at = OLD.window_started_at
BEGIN
	SELECT RAISE(IGNORE);
END;

-- A writer without an audience tag changed an open window, or has already
-- flushed and replaced it. Adopt the resulting window like any old row.
CREATE TRIGGER follow_push_adopt_untagged_update
AFTER UPDATE OF window_started_at ON follow_push_pending
WHEN OLD.audience_id IS NOT NULL AND NEW.audience_id IS OLD.audience_id
	AND OLD.successor_json IS NULL
BEGIN
	DELETE FROM follow_push_recipients
	WHERE target_kind = OLD.target_kind AND target_id = OLD.target_id;
	UPDATE follow_push_pending SET audience_id = NULL, delivery_started = 0,
		delivery_owner = NULL, delivery_until = NULL, delivery_name = NULL
	WHERE target_kind = OLD.target_kind AND target_id = OLD.target_id;
END;

-- An old writer that changes window_started_at has flushed the predecessor.
-- Promote the buffered successor in order and retain the new arrival behind
-- it. Preserve the buffered audience and sample only the new arrival's.
CREATE TRIGGER follow_push_adopt_untagged_rollover
AFTER UPDATE OF window_started_at ON follow_push_pending
WHEN OLD.successor_json IS NOT NULL AND NEW.successor_json IS NOT NULL
	AND NEW.audience_id IS OLD.audience_id AND NEW.window_started_at <> OLD.window_started_at
BEGIN
	DELETE FROM follow_push_recipients
	WHERE target_kind = OLD.target_kind AND target_id = OLD.target_id
		AND window_started_at = OLD.window_started_at;
	UPDATE follow_push_pending SET
		window_started_at = json_extract(OLD.successor_json, '$.windowStartedAt'),
		before_commit = json_extract(OLD.successor_json, '$.beforeCommit'),
		after_commit = json_extract(OLD.successor_json, '$.afterCommit'),
		ref = json_extract(OLD.successor_json, '$.ref'),
		commits_json = json_extract(OLD.successor_json, '$.commits'),
		total_commits_count = json_extract(OLD.successor_json, '$.totalCommitsCount'),
		updated_at = json_extract(OLD.successor_json, '$.updatedAt'),
		delivery_owner = NULL, delivery_until = NULL, delivery_name = NULL,
		audience_id = lower(hex(randomblob(16))),
		successor_json = json_object(
			'windowStartedAt', MAX(NEW.window_started_at, strftime('%Y-%m-%dT%H:%M:%fZ',
				json_extract(OLD.successor_json, '$.windowStartedAt'), '+0.001 seconds')),
			'beforeCommit', NEW.before_commit, 'afterCommit', NEW.after_commit, 'ref', NEW.ref,
			'commits', json(NEW.commits_json), 'totalCommitsCount', NEW.total_commits_count,
			'updatedAt', NEW.updated_at
		)
	WHERE target_kind = OLD.target_kind AND target_id = OLD.target_id;
	INSERT INTO follow_push_recipients (
		target_kind, target_id, window_started_at, follow_id, follow_revision,
		before_commit, after_commit, ref, updated_at, total_commits_count, retained_count
	)
	SELECT p.target_kind, p.target_id, json_extract(p.successor_json, '$.windowStartedAt'),
		f.id, f.updated_at, NEW.before_commit, NEW.after_commit, NEW.ref, NEW.updated_at,
		NEW.total_commits_count, json_array_length(NEW.commits_json)
	FROM follow_push_pending p JOIN follows f
		ON f.target_kind = p.target_kind AND f.target_id = p.target_id
	WHERE p.target_kind = OLD.target_kind AND p.target_id = OLD.target_id
		AND f.status = 'active' AND f.pushed_enabled = 1;
END;
