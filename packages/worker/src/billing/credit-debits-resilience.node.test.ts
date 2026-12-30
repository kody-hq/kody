import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, onTestFinished, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { creditDebitBatchSize, runCreditDebits } from './credit-debits.ts'

function createMigratedDb() {
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => sqlite.close())
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function seedWallets(sqlite: DatabaseSync, count: number) {
	const nowIso = '2026-07-15T00:00:00.000Z'
	const insertOrg = sqlite.prepare(
		`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
		 VALUES (?, ?, 'free', ?, ?)`,
	)
	const insertWallet = sqlite.prepare(
		`INSERT INTO credit_wallets (user_id, balance_micro_usd, created_at, updated_at)
		 VALUES (?, 0, ?, ?)`,
	)
	const ids: Array<string> = []
	for (let index = 0; index < count; index += 1) {
		const slug = `org-${String(index).padStart(3, '0')}`
		const id = ownerIdFromStored(slug)
		insertOrg.run(id, slug, nowIso, nowIso)
		insertWallet.run(id, nowIso, nowIso)
		ids.push(id)
	}
	return ids.sort()
}

function wrapDbWithFaults(
	db: D1Database,
	fault: (sql: string, method: 'first' | 'all' | 'run') => Error | null,
): D1Database {
	return {
		prepare(sql: string) {
			const stmt = db.prepare(sql)
			const wrap = (bound: D1PreparedStatement): D1PreparedStatement =>
				({
					bind(...values: Array<unknown>) {
						return wrap(bound.bind(...values))
					},
					async first<T = unknown>(colName?: string) {
						const err = fault(sql, 'first')
						if (err) throw err
						return colName === undefined
							? bound.first<T>()
							: bound.first<T>(colName)
					},
					async all<T = Record<string, unknown>>() {
						const err = fault(sql, 'all')
						if (err) throw err
						return bound.all<T>()
					},
					async run() {
						const err = fault(sql, 'run')
						if (err) throw err
						return bound.run()
					},
				}) as unknown as D1PreparedStatement
			return wrap(stmt)
		},
		batch: db.batch.bind(db),
	} as unknown as D1Database
}

test('runCreditDebits retries transient D1 overload on cursor and candidate queries', async () => {
	const { sqlite, db } = createMigratedDb()
	seedWallets(sqlite, 2)
	const failedOnce = new Set<string>()
	const flakyDb = wrapDbWithFaults(db, (sql, method) => {
		const key = `${method}:${sql.includes('credit_debit_cursor') ? 'cursor' : sql.includes('FROM credit_wallets w') ? 'candidates' : 'other'}`
		if (key.endsWith(':other') || failedOnce.has(key)) return null
		failedOnce.add(key)
		return new Error('D1_ERROR: D1 DB is overloaded. Too many requests queued.')
	})

	const result = await runCreditDebits({
		env: { APP_DB: flakyDb, ...createInMemoryUserMeterEnv().env } as Env,
		now: new Date('2026-07-15T12:00:00.000Z'),
	})
	expect(result).toEqual({
		scanned: 2,
		debitedUsers: 0,
		debitedMicroUsd: 0,
		autoRefilled: 0,
		failed: 0,
		done: true,
	})
	expect(failedOnce.size).toBe(3)
})

test('runCreditDebits advances cursor for completed batches when a later batch fails', async () => {
	const { sqlite, db } = createMigratedDb()
	const sortedIds = seedWallets(sqlite, creditDebitBatchSize + 5)
	let candidateCalls = 0
	const failingDb = wrapDbWithFaults(db, (sql, method) => {
		if (method === 'all' && sql.includes('FROM credit_wallets w')) {
			candidateCalls += 1
			if (candidateCalls >= 2) {
				return new Error(
					'D1_ERROR: D1 DB is overloaded. Too many requests queued.',
				)
			}
		}
		return null
	})

	await expect(
		runCreditDebits({
			env: { APP_DB: failingDb, ...createInMemoryUserMeterEnv().env } as Env,
			now: new Date('2026-07-15T12:00:00.000Z'),
		}),
	).rejects.toThrow(/D1 DB is overloaded/)

	const cursor = sqlite
		.prepare(`SELECT position FROM credit_debit_cursor WHERE singleton = 1`)
		.get() as { position: string } | undefined
	expect(cursor?.position).toBe(sortedIds[creditDebitBatchSize - 1])
})
