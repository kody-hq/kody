import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'

const systemEmailSendsTable = `CREATE TABLE system_email_sends (
	provider_message_id TEXT NOT NULL,
	recipient TEXT NOT NULL,
	sender TEXT NOT NULL,
	kind TEXT NOT NULL,
	sent_at TEXT NOT NULL,
	PRIMARY KEY (provider_message_id, recipient)
);`

function migration(name: string) {
	return readFileSync(
		new URL(`../../migrations/${name}`, import.meta.url),
		'utf8',
	)
}

test('marketing opt-in migration carries every What’s New choice, pending outbox row, and send kind', () => {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE users (id INTEGER PRIMARY KEY, stable_user_id TEXT NOT NULL);
	`)
	sqlite.exec(systemEmailSendsTable)
	sqlite.exec(migration('0300-system-email-send-keys.sql'))
	sqlite.exec(migration('0268-whats-new-email-opt-in.sql'))
	sqlite.exec(migration('0278-whats-new-consent-outbox.sql'))
	sqlite.exec(`
		INSERT INTO users (id, stable_user_id, whats_new_email_opt_in, whats_new_email_opt_in_updated_at, whats_new_email_opt_in_source) VALUES
			(1, 'opted-in', 1, '2026-11-01T00:00:00.000Z', 'signup'),
			(2, 'unsubscribed', 0, '2026-11-02T00:00:00.000Z', 'email_link'),
			(3, 'no-choice', 0, NULL, NULL),
			(4, 'admin', 1, '2026-11-03T00:00:00.000Z', 'admin');
		INSERT INTO whats_new_consent_outbox (id, recipient_id, opted_in, source, occurred_at, attempts, created_at) VALUES
			('b', 'opted-in', 1, 'signup', '2026-11-01T00:00:00.000Z', 2, '2026-11-01T00:00:01.000Z'),
			('a', 'no-choice', NULL, NULL, '2026-11-04T00:00:00.000Z', 0, '2026-11-04T00:00:01.000Z');
		INSERT INTO system_email_sends (provider_message_id, recipient, sender, kind, sent_at) VALUES
			('m1', 'x@example.com', 'news@kody.codes', 'whats_new', '2026-11-05T00:00:00.000Z'),
			('m2', 'x@example.com', 'news@kody.codes', 'whats_new_confirm', '2026-11-05T00:00:00.000Z'),
			('m3', 'x@example.com', 'kody@kody.codes', 'system', '2026-11-05T00:00:00.000Z');
		INSERT INTO system_email_send_keys (kind, idempotency_key, recipient, state, sender, provider_message_id, created_at, updated_at)
			VALUES ('whats_new', 'newsletter:c:1', 'x@example.com', 'sent', 'news@kody.codes', 'm1', '2026-11-05T00:00:00.000Z', '2026-11-05T00:00:00.000Z');
	`)

	sqlite.exec(migration('0305-marketing-email-opt-in.sql'))

	expect(
		sqlite
			.prepare(
				`SELECT stable_user_id, marketing_email_opt_in AS opted_in,
					marketing_email_opt_in_updated_at AS updated_at, marketing_email_opt_in_source AS source
				 FROM users ORDER BY id`,
			)
			.all(),
	).toEqual([
		{
			stable_user_id: 'opted-in',
			opted_in: 1,
			updated_at: '2026-11-01T00:00:00.000Z',
			source: 'signup',
		},
		{
			stable_user_id: 'unsubscribed',
			opted_in: 0,
			updated_at: '2026-11-02T00:00:00.000Z',
			source: 'email_link',
		},
		{
			stable_user_id: 'no-choice',
			opted_in: 0,
			updated_at: null,
			source: null,
		},
		{
			stable_user_id: 'admin',
			opted_in: 1,
			updated_at: '2026-11-03T00:00:00.000Z',
			source: 'admin',
		},
	])
	expect(
		sqlite
			.prepare(
				`SELECT id, recipient_id, opted_in, source, occurred_at, attempts, created_at
				 FROM marketing_consent_outbox ORDER BY rowid`,
			)
			.all(),
	).toEqual(
		sqlite
			.prepare(
				`SELECT id, recipient_id, opted_in, source, occurred_at, attempts, created_at
				 FROM whats_new_consent_outbox ORDER BY rowid`,
			)
			.all(),
	)
	expect(
		sqlite
			.prepare(
				`SELECT provider_message_id, kind FROM system_email_sends ORDER BY provider_message_id`,
			)
			.all(),
	).toEqual([
		{ provider_message_id: 'm1', kind: 'marketing' },
		{ provider_message_id: 'm2', kind: 'marketing_confirm' },
		{ provider_message_id: 'm3', kind: 'system' },
	])
	expect(
		sqlite
			.prepare(
				`SELECT kind, idempotency_key, state, provider_message_id FROM system_email_send_keys ORDER BY kind`,
			)
			.all(),
	).toEqual([
		{
			kind: 'marketing',
			idempotency_key: 'newsletter:c:1',
			state: 'sent',
			provider_message_id: 'm1',
		},
		{
			kind: 'whats_new',
			idempotency_key: 'newsletter:c:1',
			state: 'sent',
			provider_message_id: 'm1',
		},
	])
	expect(() =>
		sqlite.exec(
			`UPDATE users SET marketing_email_opt_in_source = 'newsletter_page' WHERE id = 1`,
		),
	).toThrow(/CHECK/)
	sqlite.exec(`INSERT INTO users (id, stable_user_id) VALUES (5, 'new')`)
	expect(
		sqlite
			.prepare(`SELECT marketing_email_opt_in FROM users WHERE id = 5`)
			.get(),
	).toEqual({ marketing_email_opt_in: 0 })
})

test('marketing opt-in migration mirrors writes the previous Worker makes before it is replaced', () => {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(
		`CREATE TABLE users (id INTEGER PRIMARY KEY, stable_user_id TEXT NOT NULL);`,
	)
	sqlite.exec(systemEmailSendsTable)
	for (const name of [
		'0300-system-email-send-keys.sql',
		'0268-whats-new-email-opt-in.sql',
		'0278-whats-new-consent-outbox.sql',
	]) {
		sqlite.exec(migration(name))
	}
	sqlite.exec(`
		INSERT INTO users (id, stable_user_id, whats_new_email_opt_in, whats_new_email_opt_in_updated_at, whats_new_email_opt_in_source)
			VALUES (1, 'leaving', 1, '2026-11-01T00:00:00.000Z', 'signup');
		INSERT INTO whats_new_consent_outbox (id, recipient_id, opted_in, source, occurred_at, attempts, created_at)
			VALUES ('delivered-by-old-worker', 'leaving', 1, 'signup', '2026-11-01T00:00:00.000Z', 0, '2026-11-01T00:00:01.000Z');
	`)
	sqlite.exec(migration('0305-marketing-email-opt-in.sql'))

	sqlite.exec(`
		UPDATE users SET whats_new_email_opt_in = 0,
			whats_new_email_opt_in_updated_at = '2026-11-29T00:00:00.000Z',
			whats_new_email_opt_in_source = 'email_link'
		WHERE id = 1;
		INSERT INTO users (id, stable_user_id, whats_new_email_opt_in, whats_new_email_opt_in_updated_at, whats_new_email_opt_in_source)
			VALUES (2, 'joined', 1, '2026-11-29T00:00:01.000Z', 'signup');
		INSERT INTO users (id, stable_user_id) VALUES (3, 'oauth');
		INSERT INTO whats_new_consent_outbox (id, recipient_id, opted_in, source, occurred_at, attempts, created_at)
			VALUES ('new-event', 'leaving', 0, 'email_link', '2026-11-29T00:00:00.000Z', 0, '2026-11-29T00:00:00.000Z');
		DELETE FROM whats_new_consent_outbox WHERE id = 'delivered-by-old-worker';
		INSERT INTO system_email_sends (provider_message_id, recipient, sender, kind, sent_at)
			VALUES ('m9', 'y@example.com', 'news@kody.codes', 'whats_new', '2026-11-29T00:00:00.000Z');
		INSERT INTO system_email_send_keys (kind, idempotency_key, recipient, state, created_at, updated_at)
			VALUES ('whats_new', 'newsletter:c:2', 'y@example.com', 'pending', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z');
		UPDATE system_email_send_keys SET state = 'sent', provider_message_id = 'm9'
			WHERE kind = 'whats_new' AND idempotency_key = 'newsletter:c:2' AND state = 'pending';
		INSERT INTO system_email_send_keys (kind, idempotency_key, recipient, state, created_at, updated_at)
			VALUES ('whats_new', 'newsletter:c:3', 'z@example.com', 'pending', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z');
	`)

	expect(
		sqlite
			.prepare(
				`SELECT stable_user_id, marketing_email_opt_in AS opted_in,
					marketing_email_opt_in_updated_at AS updated_at, marketing_email_opt_in_source AS source
				 FROM users ORDER BY id`,
			)
			.all(),
	).toEqual([
		{
			stable_user_id: 'leaving',
			opted_in: 0,
			updated_at: '2026-11-29T00:00:00.000Z',
			source: 'email_link',
		},
		{
			stable_user_id: 'joined',
			opted_in: 1,
			updated_at: '2026-11-29T00:00:01.000Z',
			source: 'signup',
		},
		{ stable_user_id: 'oauth', opted_in: 0, updated_at: null, source: null },
	])
	expect(
		sqlite
			.prepare(`SELECT id FROM marketing_consent_outbox ORDER BY rowid`)
			.all(),
	).toEqual([{ id: 'new-event' }])
	expect(
		sqlite
			.prepare(
				`SELECT kind FROM system_email_sends WHERE provider_message_id = 'm9'`,
			)
			.get(),
	).toEqual({ kind: 'marketing' })
	expect(
		sqlite
			.prepare(
				`SELECT kind, idempotency_key, state, provider_message_id FROM system_email_send_keys
				 WHERE idempotency_key IN ('newsletter:c:2', 'newsletter:c:3') ORDER BY idempotency_key, kind`,
			)
			.all(),
	).toEqual([
		{
			kind: 'marketing',
			idempotency_key: 'newsletter:c:2',
			state: 'sent',
			provider_message_id: 'm9',
		},
		{
			kind: 'whats_new',
			idempotency_key: 'newsletter:c:2',
			state: 'sent',
			provider_message_id: 'm9',
		},
		{
			kind: 'whats_new',
			idempotency_key: 'newsletter:c:3',
			state: 'pending',
			provider_message_id: null,
		},
	])
})

test('cleanup migration drops the What’s New schema and keeps every marketing choice', () => {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(
		`CREATE TABLE users (id INTEGER PRIMARY KEY, stable_user_id TEXT NOT NULL);`,
	)
	sqlite.exec(systemEmailSendsTable)
	for (const name of [
		'0300-system-email-send-keys.sql',
		'0268-whats-new-email-opt-in.sql',
		'0278-whats-new-consent-outbox.sql',
	]) {
		sqlite.exec(migration(name))
	}
	sqlite.exec(`
		INSERT INTO users (id, stable_user_id, whats_new_email_opt_in, whats_new_email_opt_in_updated_at, whats_new_email_opt_in_source)
			VALUES (1, 'in', 1, '2026-11-01T00:00:00.000Z', 'signup'), (2, 'never', 0, NULL, NULL);
		INSERT INTO whats_new_consent_outbox (id, recipient_id, opted_in, source, occurred_at, attempts, created_at)
			VALUES ('delivered', 'in', 1, 'signup', '2026-11-01T00:00:00.000Z', 0, '2026-11-01T00:00:01.000Z');
	`)
	sqlite.exec(migration('0305-marketing-email-opt-in.sql'))
	sqlite.exec(`
		DELETE FROM marketing_consent_outbox WHERE id = 'delivered';
		INSERT INTO users (id, stable_user_id, marketing_email_opt_in, marketing_email_opt_in_updated_at, marketing_email_opt_in_source)
			VALUES (3, 'new-worker', 1, '2026-11-29T01:00:00.000Z', 'settings');
		INSERT INTO marketing_consent_outbox (id, recipient_id, opted_in, source, occurred_at, attempts, created_at)
			VALUES ('pending', 'new-worker', 1, 'settings', '2026-11-29T01:00:00.000Z', 0, '2026-11-29T01:00:01.000Z');
		INSERT INTO system_email_send_keys (kind, idempotency_key, recipient, state, created_at, updated_at)
			VALUES ('whats_new', 'newsletter:c:1', 'x@example.com', 'sent', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z');
	`)
	sqlite.exec(migration('0307-drop-whats-new-consent.sql'))

	expect(
		sqlite
			.prepare(
				`SELECT stable_user_id, marketing_email_opt_in, marketing_email_opt_in_source FROM users ORDER BY id`,
			)
			.all(),
	).toEqual([
		{
			stable_user_id: 'in',
			marketing_email_opt_in: 1,
			marketing_email_opt_in_source: 'signup',
		},
		{
			stable_user_id: 'never',
			marketing_email_opt_in: 0,
			marketing_email_opt_in_source: null,
		},
		{
			stable_user_id: 'new-worker',
			marketing_email_opt_in: 1,
			marketing_email_opt_in_source: 'settings',
		},
	])
	expect(
		sqlite
			.prepare(
				`SELECT name FROM pragma_table_info('users') WHERE name LIKE 'whats_new%'`,
			)
			.all(),
	).toEqual([])
	expect(
		sqlite
			.prepare(`SELECT name FROM sqlite_master WHERE name LIKE '%whats_new%'`)
			.all(),
	).toEqual([])
	expect(
		sqlite.prepare(`SELECT id FROM marketing_consent_outbox`).all(),
	).toEqual([{ id: 'pending' }])
	expect(
		sqlite
			.prepare(
				`SELECT kind, idempotency_key, state FROM system_email_send_keys`,
			)
			.all(),
	).toEqual([
		{ kind: 'marketing', idempotency_key: 'newsletter:c:1', state: 'sent' },
	])
})
