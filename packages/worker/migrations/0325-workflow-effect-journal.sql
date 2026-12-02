-- One row per workflow step attempt that made (or may make) an outbound write
-- through Kody. `next_ordinal` numbers the attempt's writes in call order.
-- `run_id` binds an execution-context run to the attempt that routed it, so
-- the context's credentialed fetches journal under the same step.
CREATE TABLE workflow_effect_attempts (
	user_id TEXT NOT NULL,
	workflow_id TEXT NOT NULL,
	step TEXT NOT NULL,
	attempt INTEGER NOT NULL,
	next_ordinal INTEGER NOT NULL DEFAULT 0,
	run_id TEXT,
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	PRIMARY KEY (user_id, workflow_id, step, attempt)
);

CREATE UNIQUE INDEX idx_workflow_effect_attempts_run
	ON workflow_effect_attempts (run_id)
	WHERE run_id IS NOT NULL;

CREATE INDEX idx_workflow_effect_attempts_expiry
	ON workflow_effect_attempts (expires_at);

-- One row per non-idempotent outbound write a workflow step made, keyed by
-- workflow id + step + call ordinal. A retry of the step replays the recorded
-- response instead of sending the write again.
CREATE TABLE workflow_effect_journal (
	user_id TEXT NOT NULL,
	workflow_id TEXT NOT NULL,
	step TEXT NOT NULL,
	ordinal INTEGER NOT NULL,
	attempt INTEGER NOT NULL,
	method TEXT NOT NULL,
	target_host TEXT NOT NULL,
	fingerprint TEXT NOT NULL,
	state TEXT NOT NULL CHECK (state IN ('pending', 'completed')),
	response_status INTEGER,
	response_status_text TEXT,
	response_headers_json TEXT,
	response_body BLOB,
	response_body_state TEXT CHECK (response_body_state IN ('stored', 'omitted')),
	created_at TEXT NOT NULL,
	completed_at TEXT,
	expires_at TEXT NOT NULL,
	PRIMARY KEY (user_id, workflow_id, step, ordinal)
);

CREATE INDEX idx_workflow_effect_journal_expiry
	ON workflow_effect_journal (expires_at);
