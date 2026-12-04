import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { loadAccountBillingSummary } from '#app/account-usage-data.ts'
import { loadAccountUsageStory } from '#app/account-usage-story.ts'
import { readAccountComputeOverage } from '#worker/billing/compute-overage-account.ts'
import {
	resolveUserEntitlementFromRow,
	userEntitlementColumnsSql,
	type UserEntitlementRow,
} from '#worker/entitlements/service.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { loadCreditAttributionBreakdown } from '#worker/usage/credit-attribution.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const now = new Date('2026-10-22T12:00:00.000Z')
const orgId = 'org-billing-summary'
const createdAt = '2026-10-01T00:00:00.000Z'

/**
 * Records each statement with its sequential depth: one more than the
 * deepest statement that had finished when it started. Statements started
 * together in one `Promise.all` share a depth.
 */
function trackDepth(real: D1Database) {
	const reads: Array<{ sql: string; depth: number }> = []
	let finishedDepth = 0
	function wrap(statement: D1PreparedStatement, sql: string) {
		const run =
			(method: 'first' | 'all' | 'run' | 'raw') =>
			async (...args: Array<unknown>) => {
				const depth = finishedDepth + 1
				reads.push({ sql, depth })
				await new Promise((resolve) => setTimeout(resolve, 1))
				const call = statement[method] as (...a: Array<unknown>) => unknown
				const result = await call.apply(statement, args)
				finishedDepth = Math.max(finishedDepth, depth)
				return result
			}
		return {
			bind: (...values: Array<unknown>) => wrap(statement.bind(...values), sql),
			first: run('first'),
			all: run('all'),
			run: run('run'),
			raw: run('raw'),
		} as unknown as D1PreparedStatement
	}
	const db = {
		prepare: (sql: string) =>
			wrap(real.prepare(sql), sql.replace(/\s+/g, ' ').trim()),
	} as unknown as D1Database
	return {
		db,
		reads,
		maxDepth: () => Math.max(0, ...reads.map((read) => read.depth)),
	}
}

function seedProOrg() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory)
	const insertOrg = sqlite.prepare(
		`INSERT INTO orgs (id, slug, plan, stripe_plan, stripe_credits_eligible, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
	)
	insertOrg.run(orgId, 'acme', 'pro', 'pro', 1, createdAt, createdAt)
	insertOrg.run(
		'org-publisher',
		'publisher',
		'free',
		null,
		0,
		createdAt,
		createdAt,
	)
	sqlite
		.prepare(
			`INSERT INTO credit_wallets (user_id, balance_micro_usd, auto_refill_enabled,
				auto_refill_threshold_cents, auto_refill_amount_cents,
				auto_refill_monthly_cap_cents, created_at, updated_at)
			 VALUES (?, 4000000, 1, 500, 2000, 10000, ?, ?)`,
		)
		.run(orgId, createdAt, createdAt)
	sqlite
		.prepare(
			`INSERT INTO credit_ledger_entries (id, user_id, kind, amount_micro_usd, month, created_at)
			 VALUES ('refill-1', ?, 'auto_refill', 20000000, '2026-10', ?)`,
		)
		.run(orgId, createdAt)
	const insertPackage = sqlite.prepare(
		`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, created_at, updated_at)
		 VALUES (?, ?, ?, ?, '', ?, ?, ?)`,
	)
	insertPackage.run(
		'pkg-own',
		orgId,
		'@acme/tracker',
		'tracker',
		'src-own',
		createdAt,
		createdAt,
	)
	insertPackage.run(
		'pkg-shared',
		'org-publisher',
		'@publisher/board',
		'board',
		'src-shared',
		createdAt,
		createdAt,
	)
	const insertUnits = sqlite.prepare(
		`INSERT INTO usage_attribution_daily (user_id, day, package_id, meter, units, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
	)
	let workerDays = 0
	let rowsRead = 0
	for (const day of ['2026-10-02', '2026-10-09', '2026-10-21']) {
		for (const [packageId, units] of [
			['pkg-own', 900],
			['pkg-shared', 400],
			['', 300],
		] as const) {
			workerDays += units
			rowsRead += units * 40_000
			insertUnits.run(
				orgId,
				day,
				packageId,
				'unique_worker_days',
				units,
				createdAt,
			)
			insertUnits.run(
				orgId,
				day,
				packageId,
				'durable_object_rows_read',
				units * 40_000,
				createdAt,
			)
		}
	}
	const insertRollup = sqlite.prepare(
		`INSERT INTO usage_rollups (user_id, metric, month, event_count, updated_at)
		 VALUES (?, ?, '2026-10', ?, ?)`,
	)
	insertRollup.run(orgId, 'dynamic_worker_day', workerDays, createdAt)
	insertRollup.run(orgId, 'durable_object_rows_read', rowsRead, createdAt)
	return createD1FromSqlite(sqlite)
}

const org = {
	id: orgId as never,
	slug: 'acme',
	displayName: 'Acme',
	personal: false,
}

test('overview billing matches the usage page reads for the same org', async () => {
	const db = seedProOrg()
	const env = { APP_DB: db } as unknown as Env
	const summary = await loadAccountBillingSummary({ env, userId: 1, org, now })

	const row = await db
		.prepare(`SELECT ${userEntitlementColumnsSql()} FROM orgs WHERE id = ?`)
		.bind(orgId)
		.first<UserEntitlementRow>()
	const entitlement = await resolveUserEntitlementFromRow({
		db,
		stableUserId: orgId,
		row: row!,
		now,
	})
	const computeOverage = await readAccountComputeOverage({
		db,
		stableUserId: orgId,
		plan: entitlement.plan,
		ladder: entitlement.ladder,
		creditWallet: entitlement.creditWallet,
		limitOverrides: entitlement.limitOverrides,
		now,
	})
	const story = await loadAccountUsageStory({
		db,
		stableUserId: orgId,
		plan: entitlement.plan,
		creditWallet: entitlement.creditWallet,
		canBuyCredits: false,
		hasPaidProSubscription: true,
		computeOverage,
		now,
	})
	const breakdown = await loadCreditAttributionBreakdown({
		db,
		stableUserId: orgId,
		username: 'acme',
		computeOverage,
		now,
	})

	expect(entitlement.creditWallet).toBe('funded')
	expect(summary?.includedCompute).toEqual(story.includedCompute)
	expect(summary?.includedCompute.length).toBeGreaterThan(0)
	expect(summary?.creditsAlarm).toEqual(story.creditsAlarm)
	expect(summary?.whereItWent.totalCreditsMicroUsd).toBe(
		breakdown.totalCreditsMicroUsd,
	)
	expect(summary?.whereItWent.totalCreditsMicroUsd).toBeGreaterThan(0)
	expect(summary?.whereItWent.rows).toEqual(breakdown.rows)
	expect(summary?.whereItWent.rows.map((spend) => spend.name).sort()).toEqual(
		[
			'@acme/tracker',
			'@publisher/board (app shared by @publisher)',
			'Ad hoc',
		].sort(),
	)
})

test('overview billing reads in three sequential D1 round trips', async () => {
	const tracked = trackDepth(seedProOrg())
	const env = { APP_DB: tracked.db } as unknown as Env
	const summary = await loadAccountBillingSummary({ env, userId: 1, org, now })

	expect(summary?.whereItWent.rows.length).toBe(3)
	// Org row, then every read that only needs the org row, then labels.
	expect(tracked.maxDepth()).toBe(3)
	expect(
		tracked.reads.filter((read) => read.sql.includes('FROM credit_wallets')),
	).toHaveLength(1)
	expect(
		tracked.reads.filter((read) => read.sql.includes('FROM saved_packages')),
	).toEqual([expect.objectContaining({ depth: 3 })])
	expect(
		tracked.reads.some((read) =>
			read.sql.includes('package_app_visitor_attribution_daily'),
		),
	).toBe(false)
})
