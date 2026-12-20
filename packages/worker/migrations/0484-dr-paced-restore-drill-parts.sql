ALTER TABLE dr_paced_restore_drill_sources ADD COLUMN table_cursor TEXT;

CREATE TABLE dr_paced_restore_drill_keys (
	day TEXT NOT NULL,
	database_id TEXT NOT NULL,
	table_name TEXT NOT NULL,
	key TEXT NOT NULL,
	kind TEXT NOT NULL,
	hash TEXT,
	PRIMARY KEY (day, database_id, table_name, key)
) WITHOUT ROWID;
