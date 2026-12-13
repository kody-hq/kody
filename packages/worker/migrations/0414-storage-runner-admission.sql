CREATE TABLE storage_runner_admission (
		id INTEGER PRIMARY KEY CHECK (id = 1),
		generation INTEGER NOT NULL CHECK (generation > 0),
		state TEXT NOT NULL CHECK (state IN ('open', 'closed')),
		closed_version TEXT,
		CHECK ((state = 'closed') = (closed_version IS NOT NULL))
);

INSERT INTO storage_runner_admission (id, generation, state) VALUES (1, 1, 'open');

CREATE TABLE storage_runner_admission_objects (
		generation INTEGER NOT NULL,
		object_id TEXT NOT NULL,
		drained INTEGER NOT NULL DEFAULT 0 CHECK (drained IN (0, 1)),
		PRIMARY KEY (generation, object_id)
) WITHOUT ROWID;

CREATE INDEX storage_runner_admission_pending
	ON storage_runner_admission_objects (generation, drained, object_id);
