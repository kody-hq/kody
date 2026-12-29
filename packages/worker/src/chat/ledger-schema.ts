// Keep fragment-heavy broadcasts out of the browser’s backwards transcript
// pages. Edits, reactions and answers are projected onto the corresponding message.
export const transcriptFilter = `kind='control' OR (kind='message' AND json_extract(event,'$.threadId') IS NULL) OR
	(kind='media' AND json_extract(event,'$.final')=1)`

export const threadFilter = `kind IN ('message', 'reaction', 'answer', 'edit') AND json_extract(event,'$.threadId') IS NOT NULL`

// One row per finished linked caption stream, including an empty interruption marker.
export const finishedCaptions = `kind='media' AND json_extract(event,'$.final')=1
	AND json_extract(event,'$.sourceStreamId') IS NOT NULL`

/** All keys below live inside one org + room Durable Object. */
export function initializeChatLedger(sql: SqlStorage) {
	sql.exec(`
		CREATE TABLE IF NOT EXISTS room (
			singleton INTEGER PRIMARY KEY CHECK (singleton=1),
			org_id TEXT NOT NULL, room_id TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, deleted_by TEXT
		);
		CREATE TABLE IF NOT EXISTS inbox_watchers (
			person TEXT PRIMARY KEY, expires INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS inbox_watcher_expiry ON inbox_watchers(expires);
		CREATE TABLE IF NOT EXISTS participants (
			id TEXT PRIMARY KEY, user_id TEXT NOT NULL, actor TEXT NOT NULL,
			state TEXT NOT NULL, online_until INTEGER NOT NULL DEFAULT 0
		);
		CREATE TABLE IF NOT EXISTS notice_cutoffs (
			actor TEXT PRIMARY KEY, sequence INTEGER NOT NULL, presence_ms INTEGER NOT NULL
		);
		CREATE TABLE IF NOT EXISTS activity (
			actor TEXT PRIMARY KEY, thread INTEGER, expires INTEGER NOT NULL, value TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS holds (
			subject TEXT NOT NULL, person TEXT NOT NULL, actor TEXT NOT NULL,
			PRIMARY KEY (subject,person)
		);
		CREATE TABLE IF NOT EXISTS trust (
			person TEXT NOT NULL, subject TEXT NOT NULL, PRIMARY KEY (person,subject)
		);
		CREATE TABLE IF NOT EXISTS events (
			sequence INTEGER PRIMARY KEY, author TEXT NOT NULL, kind TEXT NOT NULL,
			event TEXT NOT NULL, receipt TEXT, UNIQUE (author,receipt)
		);
		CREATE INDEX IF NOT EXISTS main_transcript ON events(sequence) WHERE ${transcriptFilter};
		CREATE INDEX IF NOT EXISTS stream_attachment ON events(json_extract(event,'$.attachment.id')) WHERE kind='media';
		CREATE INDEX IF NOT EXISTS finished_captions ON events(json_extract(event,'$.sourceStreamId'),sequence) WHERE ${finishedCaptions};
 DROP INDEX IF EXISTS thread_events;
 CREATE INDEX IF NOT EXISTS thread_events_with_edits ON events(json_extract(event,'$.threadId'),sequence) WHERE ${threadFilter};
 CREATE TABLE IF NOT EXISTS threads (
 root INTEGER PRIMARY KEY, replies INTEGER NOT NULL, latest INTEGER NOT NULL UNIQUE
 );
		CREATE INDEX IF NOT EXISTS edit_targets ON events(json_extract(event,'$.target')) WHERE kind='edit';
 CREATE TABLE IF NOT EXISTS message_edits (target INTEGER PRIMARY KEY, patch TEXT NOT NULL);
		CREATE TABLE IF NOT EXISTS questions (
			target INTEGER PRIMARY KEY, person TEXT NOT NULL, answer INTEGER
		);
		CREATE TABLE IF NOT EXISTS reactions (
			target INTEGER NOT NULL, actor TEXT NOT NULL, emoji TEXT NOT NULL,
			active INTEGER NOT NULL, sequence INTEGER NOT NULL,
			PRIMARY KEY (target,actor,emoji)
		);
		CREATE TABLE IF NOT EXISTS streams (
			id TEXT PRIMARY KEY, actor TEXT NOT NULL, last_index INTEGER NOT NULL,
			media_type TEXT NOT NULL, ended INTEGER NOT NULL, bytes INTEGER NOT NULL,
			expires INTEGER, broadcaster TEXT
		);
		CREATE INDEX IF NOT EXISTS open_streams ON streams(expires) WHERE ended=0;
		CREATE TABLE IF NOT EXISTS stream_parts (
			stream TEXT NOT NULL, part INTEGER NOT NULL, sequence INTEGER NOT NULL,
			PRIMARY KEY (stream,part)
		);
		CREATE TABLE IF NOT EXISTS subscriptions (
			actor TEXT PRIMARY KEY, person TEXT NOT NULL, human INTEGER NOT NULL,
			mode TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0, since INTEGER NOT NULL DEFAULT 0
		);
		CREATE INDEX IF NOT EXISTS browser_subscriptions ON subscriptions(person) WHERE human=1;
		CREATE TABLE IF NOT EXISTS all_messages_since (
			actor TEXT PRIMARY KEY, since INTEGER NOT NULL
		);
		CREATE TABLE IF NOT EXISTS alerts (
			person TEXT NOT NULL, sequence INTEGER NOT NULL, PRIMARY KEY(person,sequence)
		);
		CREATE TABLE IF NOT EXISTS voice_targets (
			stream TEXT PRIMARY KEY, targets TEXT NOT NULL, origin INTEGER NOT NULL
		);
		CREATE TABLE IF NOT EXISTS voice_callouts (
			sequence INTEGER PRIMARY KEY, targets TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS voice_calls (
			actor TEXT PRIMARY KEY, at INTEGER NOT NULL
		);
		CREATE TABLE IF NOT EXISTS actor_alerts (
			actor TEXT NOT NULL, sequence INTEGER NOT NULL, PRIMARY KEY(actor,sequence)
		);
		CREATE TABLE IF NOT EXISTS presence (
			actor TEXT PRIMARY KEY, routing TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS tickets (
			token TEXT PRIMARY KEY, proof TEXT NOT NULL, expires INTEGER NOT NULL
		);
		CREATE TABLE IF NOT EXISTS outbox (
			id INTEGER PRIMARY KEY AUTOINCREMENT, notice TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS routed_outbox (
			id INTEGER PRIMARY KEY AUTOINCREMENT, after_id INTEGER NOT NULL, notice TEXT NOT NULL
		);
		CREATE INDEX IF NOT EXISTS routed_outbox_order ON routed_outbox(after_id);
	`)
}
