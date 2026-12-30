import {
	applyD1Migrations,
	runInDurableObject,
	type D1Migration,
} from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { createCountingD1 } from '#worker/test-support/counting-d1.ts'
import {
	earlyAdopterMonthlyAllowanceCents,
	monthlyFreeAllowanceCents,
} from '#universal/usage-credit-policy.ts'
import { TrackedUsageCounter } from './tracked-counter.ts'

test('funding reads only matching legacy debits once across three checkpoint months', async () => {
	const { APP_DB: db, TEST_MIGRATIONS: migrations } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, migrations)
	const org = 'b'.repeat(64)
	const month = '2026-12'
	await db.batch([
		db
			.prepare(`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			VALUES (?, 'funding-test', 'pro', '2026-01-01', '2026-01-01')`)
			.bind(org),
		db
			.prepare(`INSERT INTO tracked_usage_checkpoints (org_id, month, cost_nanos, covered_nanos, paid_micro)
			VALUES (?1, '2026-11', 0, 0, 0), (?1, '2026-12', 0, 0, 0), (?1, '2027-01', 0, 0, 0)`)
			.bind(org),
		db
			.prepare(`WITH RECURSIVE entries(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM entries WHERE n < 120)
			INSERT INTO credit_ledger_entries (id, user_id, kind, amount_micro_usd, meter, month, created_at)
			SELECT 'entry-' || n, ?, 'debit', -10,
				CASE WHEN n <= 20 THEN 'chat' ELSE 'tracked_cost' END, '2026-12', '2026-12-02'
			FROM entries`)
			.bind(org),
		db
			.prepare(`INSERT INTO credit_ledger_entries (id, user_id, kind, amount_micro_usd, meter, month, created_at)
			VALUES ('other', 'other', 'debit', -1, 'chat', '2026-12', '2026-12-01'),
				   ('late', ?1, 'debit', -2, 'chat', '2026-11', '2026-12-02'),
				   ('early', ?1, 'debit', -3, 'chat', '2026-12', '2026-11-30'),
				   ('positive', ?1, 'debit', 4, 'chat', '2026-12', '2026-12-02'),
				   ('grant', ?1, 'admin_grant', 5, NULL, '2026-12', '2026-12-02'),
				   ('first', ?1, 'debit', -6, 'cpu', '2026-12', '2026-12-01')`)
			.bind(org),
	])
	const counted = createCountingD1(db)
	const stub = env.USER_METER.get(env.USER_METER.idFromName(org))
	const snapshot = await runInDurableObject(stub, async (_instance, state) =>
		new TrackedUsageCounter(state.storage.sql, counted.db, org).snapshot(month),
	)
	expect(snapshot.legacyDebitNanos).toBe(206_000)
	expect(counted.statements).toHaveLength(1)

	// Allow room for the owner, wallet, switches and checkpoints. Repeating
	// the ledger sum per month alone would read at least 63 rows.
	const query = counted.statements[0]!
	const bind = [
		org,
		month,
		earlyAdopterMonthlyAllowanceCents,
		monthlyFreeAllowanceCents,
	]
	const replay = await db
		.prepare(query)
		.bind(...bind)
		.all()
	expect(replay.results).toHaveLength(3)
	expect(replay.meta.rows_read).toBeLessThan(40)
	const plan = await db
		.prepare('EXPLAIN QUERY PLAN ' + query)
		.bind(...bind)
		.all<{ detail: string }>()
	expect(plan.results.map((row) => row.detail)).toContainEqual(
		expect.stringContaining(
			'USING COVERING INDEX idx_credit_ledger_legacy_debits',
		),
	)
})

test('cached funding serves repeated add and exhausted checks with one D1 read and bypasses cache on stop', async () => {
	const { APP_DB: db, TEST_MIGRATIONS: migrations } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, migrations)
	const org = 'c'.repeat(64)
	const at = new Date(Date.now() + 60_000).toISOString()
	const month = at.slice(0, 7)
	await db.batch([
		db
			.prepare(`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			VALUES (?, 'cache-test', 'pro', '2026-01-01', '2026-01-01')`)
			.bind(org),
		db
			.prepare(`INSERT INTO credit_ledger_entries (id, user_id, kind, amount_micro_usd, meter, month, created_at)
			VALUES ('legacy-1', ?, 'debit', -100, 'chat', ?, ?)`)
			.bind(org, month, at),
	])
	const counted = createCountingD1(db)
	const stub = env.USER_METER.get(env.USER_METER.idFromName(org))
	await runInDurableObject(stub, async (_instance, state) => {
		const counter = new TrackedUsageCounter(state.storage.sql, counted.db, org)
		// First exhausted() populates the cache (1 D1 query).
		expect(await counter.exhausted(at)).toBeNull()
		expect(counted.statements).toHaveLength(1)
		// Subsequent exhausted() and add() calls reuse cached funding (0 additional D1 queries).
		expect(await counter.exhausted(at)).toBeNull()
		await counter.add({ id: 'd1', sentAtMs: Date.now(), at, nanos: 1_000 })
		await counter.add({ id: 'd2', sentAtMs: Date.now(), at, nanos: 1_000 })
		expect(await counter.exhausted(at)).toBeNull()
		expect(counted.statements).toHaveLength(1)
		// snapshot() always performs a live read and refreshes the cache.
		expect((await counter.snapshot(month)).cost).toBe(2_000)
		expect(counted.statements).toHaveLength(2)
	})
})
