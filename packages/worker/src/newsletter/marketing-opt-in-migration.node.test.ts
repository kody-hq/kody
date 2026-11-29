import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'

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
		CREATE TABLE system_email_sends (
			provider_message_id TEXT NOT NULL,
			recipient TEXT NOT NULL,
			sender TEXT NOT NULL,
			kind TEXT NOT NULL,
			sent_at TEXT NOT NULL,
			PRIMARY KEY (provider_message_id, recipient)
		);
		CREATE TABLE system_email_send_keys (
			kind TEXT NOT NULL,
			idempotency_key TEXT NOT NULL,
			PRIMARY KEY (kind, idempotency_key)
		);
	`)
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
		INSERT INTO system_email_sends VALUES
			('m1', 'x@example.com', 'news@kody.codes', 'whats_new', '2026-11-05T00:00:00.000Z'),
			('m2', 'x@example.com', 'news@kody.codes', 'whats_new_confirm', '2026-11-05T00:00:00.000Z'),
			('m3', 'x@example.com', 'kody@kody.codes', 'system', '2026-11-05T00:00:00.000Z');
		INSERT INTO system_email_send_keys VALUES ('whats_new', 'newsletter:c:1');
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
		sqlite.prepare(`SELECT kind FROM system_email_send_keys`).all(),
	).toEqual([{ kind: 'marketing' }])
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
