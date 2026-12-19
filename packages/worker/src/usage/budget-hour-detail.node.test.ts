import { expect, onTestFinished, test, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { syncOrgBudgetSpendFromCreditLedger } from '#worker/entitlements/budget-gate.ts'
import {
	buildBudgetSpendActorWeights,
	type BudgetSpendAttributionDailyUnit as Unit,
} from '#universal/budget-spend-attribution.ts'
import {
	buildBudgetHourDetailQuery,
	refineBudgetHours,
} from './budget-hour-detail.ts'

const day = '2026-12-19'
const hour = 7
const start = Date.parse(day + 'T07:00:00Z')
const meter = 'customer_code_cpu_ms'
const base = { day, hour, meter, automationSource: '' } as const
const orgId = 'team'
const env = {
	CLOUDFLARE_ACCOUNT_ID: 'test',
	CLOUDFLARE_API_TOKEN: 'fixture',
	SENTRY_ENVIRONMENT: 'preview',
}
const dailyUnits: Array<Unit> = [
	{ ...base, hour: 6, actorUserId: 'included', units: 50_000_000 },
	{
		...base,
		actorUserId: 'alice',
		firstMs: start + 10_000,
		lastMs: start + 10_999,
		units: 1_000_000,
	},
	{
		...base,
		actorUserId: 'bob',
		firstMs: start,
		lastMs: start + 30_999,
		units: 2_000_000,
	},
	{
		...base,
		actorUserId: '',
		automationSource: 'schedule',
		firstMs: start + 40_000,
		lastMs: start + 40_999,
		units: 500_000,
	},
]
const replay = (rows: ReadonlyArray<Unit>, needsDetail?: Set<string>) =>
	buildBudgetSpendActorWeights({
		meter,
		dailyUnits: rows,
		include: 50_000_000,
		debits: [
			{ from: 1_000_000, to: 2_000_000, microUsd: 40_000 },
			{ from: 3_000_000, to: 3_500_000, microUsd: 20_000 },
		],
		needsDetail,
	})

const point = (actor: string, at: number, units = 1_000_000) => ({
	observed_second: String(Math.floor((start + at) / 1000)),
	recorded_at: new Date(start + at).toISOString(),
	actor_user_id: actor,
	automation_source: actor === 'schedule' ? 'schedule' : '',
	units: String(units),
})

const details = [
	point('bob', 50),
	point('alice', 10_700),
	point('bob', 30_005),
	point('schedule', 40_010, 500_000),
]
const hours = new Set([day + 'T07'])

async function refine(data: typeof details) {
	const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
		Response.json({ data }),
	)
	vi.stubGlobal('fetch', fetch)
	try {
		const refined = await refineBudgetHours({
			env,
			orgId,
			meter,
			dailyUnits,
			hours,
		})
		const sql = String(fetch.mock.calls[0]?.[1]?.body)
		expect(sql).toContain('FROM kody_usage_events_preview')
		expect(sql).toContain("blob1 = 'team'")
		expect(sql).toContain("blob2 = 'dynamic_worker_cpu' AND blob6 IN")
		expect(sql).toContain("timestamp >= toDateTime('2026-12-19 07:00:00')")
		expect(sql).toContain("timestamp < toDateTime('2026-12-19 08:00:00')")
		expect(sql).toContain('LIMIT 10001')
		return refined
	} finally {
		vi.unstubAllGlobals()
	}
}

test('interleaved subjects require matching detail before assigning the two paid intervals in an hour', async () => {
	const pending = new Set<string>()
	expect(replay(dailyUnits, pending)).toEqual([])
	expect(pending).toEqual(hours)
	const refined = await refine(details)
	expect(replay(refined!)).toEqual([
		{ actorUserId: 'alice', automationSource: null, weight: 40_000 },
		{ actorUserId: null, automationSource: 'schedule', weight: 20_000 },
	])
	expect(replay([...refined!].reverse())).toEqual(replay(refined!))
})

test('reject a newer, missing or reassigned sample even if the org total is unchanged', async () => {
	expect(await refine([...details, point('other', 55_000)])).toBeNull()
	expect(await refine(details.slice(1))).toBeNull()
	expect(await refine([point('bob', 45_000), ...details.slice(1)])).toBeNull()
	expect(await refine([point('alice', 50), ...details.slice(1)])).toBeNull()
	expect(
		await refine(Array.from({ length: 10_001 }, () => details[0]!)),
	).toBeNull()
})

test('reject a narrower time range even when every subject has the same hourly units', async () => {
	// Moving Bob's first point past Alice would transfer her whole debit to him.
	expect(
		await refine([details[1]!, point('bob', 11_500), ...details.slice(2)]),
	).toBeNull()
	expect(
		await refine([...details.slice(0, 2), point('bob', 29_005), details[3]!]),
	).toBeNull()
})

test('retain the zero-CPU boundary and use recorded milliseconds to order a tie within one second', async () => {
	const sameSecond = (at: number) => [
		point('bob', 50, 0),
		point('bob', at),
		...details.slice(1),
	]
	const timed = await refine(sameSecond(10_100))
	expect(replay(timed!)).toEqual(replay((await refine(details))!))
	const ambiguous = await refine(sameSecond(10_700))
	expect(replay(ambiguous!)).toEqual([])
})

test('query only the affected hours and reject invalid org ids and times', () => {
	const args = { orgId, hours, meter, dataset: 'kody_usage_events' } as const
	expect(
		buildBudgetHourDetailQuery({ ...args, orgId: "owner' OR 1=1" }),
	).toBeNull()
	expect(
		buildBudgetHourDetailQuery({ ...args, hours: new Set(["bad'quote"]) }),
	).toBeNull()
	const sql = buildBudgetHourDetailQuery({
		...args,
		hours: new Set([day + 'T15', ...hours]),
	})
	expect(sql).toContain(
		'toUnixTimestamp(toStartOfHour(timestamp)) IN (' +
			start / 1000 +
			', ' +
			(start / 1000 + 8 * 3600) +
			')',
	)
})

test('an ambiguous or unavailable CPU order leaves day spend live, then replaces counters from the same ledger', async () => {
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => sqlite.close())
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const month = day.slice(0, 7)
	const now = new Date(start + 3_600_000)
	sqlite
		.prepare(
			"INSERT INTO orgs (id,slug,plan,created_at,updated_at) VALUES ('team','team','pro',?,?)",
		)
		.run(now.toISOString(), now.toISOString())
	const insert = sqlite.prepare(`INSERT INTO credit_ledger_entries
		(id, user_id, kind, amount_micro_usd, meter, month, units, created_at)
		VALUES (?, 'team', 'debit', ?, ?, ?, ?, ?)`)
	insert.run(
		'debit:team:2026-12:customer_code_cpu_ms:1000000',
		-40_000,
		meter,
		month,
		1_000_000,
		now.toISOString(),
	)
	insert.run(
		'debit:team:2026-12:customer_code_cpu_ms:3000000',
		-20_000,
		meter,
		month,
		500_000,
		now.toISOString(),
	)
	insert.run(
		'debit:team:2026-12:unique_worker_days:0',
		-4_000,
		'unique_worker_days',
		month,
		1,
		now.toISOString(),
	)
	const replace = vi.fn(async () => {})
	const recompute = vi.fn(async () => {})
	const namespace = {
		idFromName: (name: string) => name,
		get: () => ({
			replaceBudgetSpendFromLedger: replace,
			recomputeBudgetSpend: recompute,
		}),
	} as unknown as DurableObjectNamespace
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(Response.json({ data: details.slice(1) }))
		.mockRejectedValueOnce(new Error('missing timing sample'))
		.mockImplementation(async () => Response.json({ data: details }))
	vi.stubGlobal('fetch', fetch)
	onTestFinished(() => {
		vi.unstubAllGlobals()
	})
	consoleWarn.mockImplementationOnce(() => {})
	const settle = () =>
		syncOrgBudgetSpendFromCreditLedger({
			db,
			env: { ...env, USER_METER: namespace },
			orgId: ownerIdFromStored(orgId),
			month,
			now,
			includes: [{ meter, include: 50_000_000 }],
			dailyUnits: [
				...dailyUnits,
				{
					...base,
					actorUserId: 'carol',
					meter: 'unique_worker_days',
					units: 1,
				},
			],
		})
	for (let i = 0; i < 2; i++) {
		await settle()
		expect(recompute).toHaveBeenLastCalledWith({
			month,
			users: { carol: 4_000 },
			automation: 0,
			byMeter: {
				unique_worker_days: { users: { carol: 4_000 }, automation: 0 },
			},
		})
		expect(replace).not.toHaveBeenCalled()
	}
	for (let i = 0; i < 2; i++) {
		await settle()
		expect(replace).toHaveBeenLastCalledWith({
			month,
			users: { alice: 40_000, carol: 4_000 },
			automation: 20_000,
			byMeter: {
				unique_worker_days: { users: { carol: 4_000 }, automation: 0 },
				customer_code_cpu_ms: { users: { alice: 40_000 }, automation: 20_000 },
			},
		})
	}
	expect(consoleWarn).toHaveBeenCalledWith('org-budget-hour-detail-failed', {
		meter,
		name: 'Error',
	})
	expect(fetch).toHaveBeenCalledTimes(4)
	expect(recompute).toHaveBeenCalledTimes(2)
	expect(replace).toHaveBeenCalledTimes(2)
})
