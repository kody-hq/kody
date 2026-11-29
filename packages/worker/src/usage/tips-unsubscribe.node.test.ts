import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testCookieSecret } from '#worker/test-support/auth-provider-harness.ts'
import {
	buildTipsUnsubscribeUrl,
	createTipsUnsubscribeToken,
	isTipsEmailsOptedOut,
	mintTipsUnsubscribeUrl,
	optOutTipsEmails,
	tipsUnsubscribeHeaders,
	verifyTipsUnsubscribeToken,
} from './tips-unsubscribe.ts'

const env = { COOKIE_SECRET: testCookieSecret } as Pick<Env, 'COOKIE_SECRET'>

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

test('tips unsubscribe tokens verify, opt-out is idempotent, and headers are RFC one-click', async () => {
	const token = await runEdge(
		createTipsUnsubscribeToken({
			env,
			userId: ownerIdFromStored('user-tips'),
		}),
	)
	expect(await runEdge(verifyTipsUnsubscribeToken({ env, token }))).toEqual({
		userId: ownerIdFromStored('user-tips'),
	})
	expect(
		await runEdge(
			verifyTipsUnsubscribeToken({
				env,
				token: `${token.slice(0, -2)}xx`,
			}),
		),
	).toBeNull()
	expect(
		await runEdge(
			verifyTipsUnsubscribeToken({
				env: { COOKIE_SECRET: `${testCookieSecret}-other` },
				token,
			}),
		),
	).toBeNull()

	const url = await runEdge(
		mintTipsUnsubscribeUrl({
			env,
			appBaseUrl: 'https://kody.codes',
			userId: ownerIdFromStored('user-tips'),
		}),
	)
	expect(url).toContain('/unsubscribe/tips?token=')
	expect(tipsUnsubscribeHeaders(url)).toEqual({
		'List-Unsubscribe': `<${url}>`,
		'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
	})
	expect(
		buildTipsUnsubscribeUrl({ appBaseUrl: 'https://kody.codes/', token }),
	).toBe(
		`https://kody.codes/unsubscribe/tips?token=${encodeURIComponent(token)}`,
	)

	const { db } = createDb()
	await db
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id)
			 VALUES ('tips', 'tips@example.com', 'x', 'user-tips')`,
		)
		.run()
	expect(
		await runEdge(
			isTipsEmailsOptedOut({ db, userId: ownerIdFromStored('user-tips') }),
		),
	).toBe(false)
	expect(
		await runEdge(
			optOutTipsEmails({
				db,
				userId: ownerIdFromStored('user-tips'),
				now: new Date('2026-09-07T12:00:00.000Z'),
			}),
		),
	).toEqual({ optedOut: true, alreadyOptedOut: false })
	expect(
		await runEdge(
			isTipsEmailsOptedOut({ db, userId: ownerIdFromStored('user-tips') }),
		),
	).toBe(true)
	expect(
		await runEdge(
			optOutTipsEmails({
				db,
				userId: ownerIdFromStored('user-tips'),
				now: new Date('2026-09-08T12:00:00.000Z'),
			}),
		),
	).toEqual({ optedOut: true, alreadyOptedOut: true })
	expect(
		await runEdge(
			optOutTipsEmails({
				db,
				userId: ownerIdFromStored('missing'),
				now: new Date(),
			}),
		),
	).toEqual({ optedOut: false, alreadyOptedOut: false })
})

test('0053 creates user_tips_email_opt_outs when rewritten 0050 was already applied', async () => {
	const migrations = new URL('../../migrations/', import.meta.url)
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrations)
	sqlite.exec('DROP TABLE user_tips_email_opt_outs')
	sqlite.exec(
		readFileSync(
			new URL('0053-user-tips-email-opt-outs.sql', migrations),
			'utf8',
		),
	)
	const db = createD1FromSqlite(sqlite)
	await db
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id)
			 VALUES ('catchup', 'catchup@example.com', 'x', 'user-catchup')`,
		)
		.run()
	expect(
		await runEdge(
			isTipsEmailsOptedOut({
				db,
				userId: ownerIdFromStored('user-catchup'),
			}),
		),
	).toBe(false)
	expect(
		await runEdge(
			optOutTipsEmails({
				db,
				userId: ownerIdFromStored('user-catchup'),
				now: new Date('2026-09-07T12:00:00.000Z'),
			}),
		),
	).toEqual({ optedOut: true, alreadyOptedOut: false })
	expect(
		await runEdge(
			isTipsEmailsOptedOut({
				db,
				userId: ownerIdFromStored('user-catchup'),
			}),
		),
	).toBe(true)
})
