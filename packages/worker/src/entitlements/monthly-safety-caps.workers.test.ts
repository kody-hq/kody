import { env } from 'cloudflare:test'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, onTestFinished, test } from 'vitest'
import { applyAdminOrgLimitOverrideChanges } from '#worker/admin/org-limit-overrides.ts'
import { ensureCreditWalletTestSchema } from '#worker/billing/test-schema.ts'
import { isMonthlySafetyCapError } from '#worker/entitlements/errors.ts'
import {
	assertWithinComputeInclude,
	consumeDailyEntitlement,
	consumeExecuteUniqueWorkerDay,
} from '#worker/entitlements/service.ts'
import { assertCallerCanAccessCapability } from '#mcp/capabilities/access-control.ts'
import {
	adminMonthlySafetyCapCrossingsAcknowledgeCapability,
	adminMonthlySafetyCapCrossingsListCapability,
	adminMonthlySafetyCapHeavyOrgsCapability,
	adminMonthlySafetyCapUtilizationCapability,
} from '#mcp/capabilities/admin/admin-monthly-safety-caps.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { admitHostedExecuteCall } from '#mcp/execute-admission.ts'
import { toMcpEntitlementMetadata } from '#mcp/entitlement-metadata.ts'
import { toApiError } from '#worker/open-api/errors.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { consoleInfo, consoleWarn } from '#worker/test-support/console-spies.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import {
	listMonthlySafetyCapCrossings,
	recordMonthlySafetyCapCrossings,
} from '#worker/usage/monthly-safety-cap-crossings.ts'
import { durationMsToDurableObjectGbSeconds } from '#universal/durable-object-duration.ts'
import {
	monthlySafetyCapMeters,
	monthlySafetyCapPlanLimits,
	monthlySafetyCaps,
	type MonthlySafetyCapMeter,
} from '#universal/monthly-safety-caps.ts'

const now = new Date('2026-12-28T12:00:00.000Z')
const month = '2026-12'
const resetAt = '2027-01-01T00:00:00.000Z'
const adminId = testStableUserIdFromEmail('caps-admin@example.com')

beforeEach(() => {
	consoleWarn.mockImplementation(() => {})
})

type SeededOrg = { email: string; stableUserId: string; username: string }

async function ensureSchema() {
	await ensureCreditWalletTestSchema(env.APP_DB)
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			`CREATE TABLE IF NOT EXISTS feature_flags (
	key TEXT PRIMARY KEY NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 0,
	rollout_percent INTEGER,
	note TEXT NOT NULL DEFAULT '',
	audience TEXT NOT NULL DEFAULT 'everyone',
	updated_by INTEGER,
	updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
)`,
		),
		env.APP_DB.prepare(
			`CREATE TABLE IF NOT EXISTS feature_flag_org_overrides (
	flag_key TEXT NOT NULL,
	org_id TEXT NOT NULL,
	enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
	note TEXT NOT NULL DEFAULT '',
	updated_by TEXT,
	updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
	PRIMARY KEY (flag_key, org_id)
)`,
		),
		env.APP_DB.prepare(
			`INSERT INTO feature_flags (key, enabled) VALUES ('monthly-safety-cap-enforce', 1)
			 ON CONFLICT (key) DO UPDATE SET enabled = 1`,
		),
	])
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS monthly_safety_cap_crossings (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	org_id TEXT NOT NULL,
	meter TEXT NOT NULL,
	threshold INTEGER NOT NULL CHECK (threshold IN (25, 50, 75, 100)),
	month TEXT NOT NULL,
	usage_value REAL NOT NULL,
	cap_value REAL NOT NULL,
	crossed_at TEXT NOT NULL,
	acknowledged_at TEXT,
	UNIQUE (org_id, meter, threshold, month)
)`,
	).run()
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS org_audit_events (
	id TEXT PRIMARY KEY NOT NULL,
	org_id TEXT NOT NULL,
	actor_user_id TEXT,
	actor_username TEXT,
	credential_kind TEXT,
	credential_id TEXT,
	action TEXT NOT NULL,
	resource_type TEXT,
	resource_id TEXT,
	target_user_id TEXT,
	result TEXT NOT NULL CHECK (result IN ('success', 'failure', 'denied')),
	details_json TEXT,
	ip_hash TEXT,
	created_at TEXT NOT NULL
)`,
	).run()
}

async function seedOrg(label: string): Promise<SeededOrg> {
	await ensureSchema()
	const email = `${label}-${crypto.randomUUID()}@example.com`
	const stableUserId = testStableUserIdFromEmail(email)
	const username = `${label}-${crypto.randomUUID().slice(0, 8)}`
	await env.APP_DB.prepare(
		`INSERT INTO users (
			username, email, password_hash, email_verified_at, stable_user_id
		) VALUES (?, ?, ?, ?, ?)`,
	)
		.bind(
			username,
			email,
			'test-password-hash',
			now.toISOString(),
			stableUserId,
		)
		.run()
	await provisionPersonalOrg(env.APP_DB, {
		stableUserId,
		username,
		plan: 'free',
		stripeCustomerId: null,
		stripePlan: null,
		stripeCreditsEligible: 0,
		createdAt: now.toISOString(),
	})
	return { email, stableUserId, username }
}

const gbSecondsToMs = 1 / durationMsToDurableObjectGbSeconds(1)

/** Rollup rows that put exactly one meter at `fraction` of its default cap. */
function rollupsFor(meter: MonthlySafetyCapMeter, fraction: number) {
	const cap = monthlySafetyCapPlanLimits[monthlySafetyCaps[meter].field]
	const amount = Math.ceil(cap * fraction)
	const row = (
		metric: string,
		values: { events?: number; durationMs?: number; cpuMs?: number },
	) => ({
		metric,
		events: values.events ?? 0,
		durationMs: values.durationMs ?? 0,
		cpuMs: values.cpuMs ?? 0,
	})
	switch (meter) {
		case 'tracked_cost_cents':
			// $150 of worker-compute days alone. Tracked cost is first in the
			// table, so it is the meter reported.
			return [
				row('dynamic_worker_day', { events: Math.ceil(75_000 * fraction) }),
			]
		case 'worker_compute_days':
			return [row('dynamic_worker_day', { events: amount })]
		case 'dynamic_worker_cpu_ms':
			return [row('dynamic_worker_cpu', { cpuMs: amount })]
		case 'customer_code_cpu_ms':
			return [row('customer_code_cpu_ms', { cpuMs: amount })]
		case 'durable_object_gb_seconds':
			return [
				row('durable_object_gb_seconds', {
					durationMs: Math.ceil(amount * gbSecondsToMs),
				}),
			]
		case 'durable_object_rows_read':
			return [row('durable_object_rows_read', { events: amount })]
		case 'durable_object_platform_rows_read':
			return [row('durable_object_platform_rows_read', { events: amount })]
		case 'executes':
			return [row('execute', { events: amount })]
		case 'job_runs':
			return [row('job_run', { events: amount })]
		case 'package_exports':
			return [row('package_export', { events: amount })]
		case 'outbound_fetches':
			return [row('outbound_fetch', { events: amount })]
		default: {
			const exhaustive: never = meter
			throw new Error(`Unknown meter ${String(exhaustive)}`)
		}
	}
}

async function setUsage(
	org: SeededOrg,
	meter: MonthlySafetyCapMeter,
	fraction: number,
	usageMonth = month,
) {
	await env.APP_DB.batch(
		rollupsFor(meter, fraction).map((row) =>
			env.APP_DB.prepare(
				`INSERT INTO usage_rollups (
					user_id, metric, month, event_count, total_duration_ms, total_cpu_ms
				) VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT (user_id, metric, month) DO UPDATE SET
					event_count = excluded.event_count,
					total_duration_ms = excluded.total_duration_ms,
					total_cpu_ms = excluded.total_cpu_ms`,
			).bind(
				org.stableUserId,
				row.metric,
				usageMonth,
				row.events,
				row.durationMs,
				row.cpuMs,
			),
		),
	)
}

function outboundFetch(org: SeededOrg, at = now) {
	return consumeDailyEntitlement({
		db: env.APP_DB,
		env,
		userId: ownerIdFromStored(org.stableUserId),
		email: org.email,
		resource: 'outbound_fetches_per_day',
		now: at,
	})
}

async function caught(promise: Promise<unknown>) {
	return await promise.then(
		() => null,
		(error: unknown) => error,
	)
}

test.each([
	{ offset: 1, days: 999, cap: null },
	{ offset: 1, days: 1000, cap: 200 },
	{ offset: 0, days: 1499, cap: null },
	{ offset: -1, days: 1500, cap: 300 },
])(
	'temporary tracked cost stop with creation offset $offset ms and $days days',
	async ({ offset, days, cap }) => {
		const org = await seedOrg('cost-stop')
		const key = 'temporary-tracked-cost-cap'
		onTestFinished(async () => {
			await env.APP_DB.prepare(
				'DELETE FROM feature_flag_org_overrides WHERE flag_key = ?',
			)
				.bind(key)
				.run()
			await env.APP_DB.prepare('DELETE FROM feature_flags WHERE key = ?')
				.bind(key)
				.run()
		})
		const cutoff = new Date(now.getTime() - offset).toISOString()
		await env.APP_DB.prepare(
			'INSERT OR REPLACE INTO feature_flags (key, enabled, note) VALUES (?, 1, ?)',
		)
			.bind(key, cutoff)
			.run()
		await env.APP_DB.prepare(
			"INSERT INTO usage_rollups (user_id, metric, month, event_count) VALUES (?, 'dynamic_worker_day', ?, ?)",
		)
			.bind(org.stableUserId, month, days)
			.run()
		const error = await caught(outboundFetch(org))
		if (!cap) {
			expect(error).toBeNull()
			return
		}
		expect(error).toMatchObject({
			details: { meter: 'tracked_cost_cents', cap, resetAt },
		})
		expect(String(error)).toContain(`$${cap / 100} monthly tracked cost limit`)
		await outboundFetch(org, new Date(resetAt))
		await env.APP_DB.prepare("UPDATE orgs SET stripe_plan = 'pro' WHERE id = ?")
			.bind(org.stableUserId)
			.run()
		await outboundFetch(org)
		await env.APP_DB.prepare('UPDATE orgs SET stripe_plan = NULL WHERE id = ?')
			.bind(org.stableUserId)
			.run()
		await env.APP_DB.prepare(
			'INSERT INTO feature_flag_org_overrides (flag_key, org_id, enabled) VALUES (?, ?, 0)',
		)
			.bind(key, org.stableUserId)
			.run()
		await outboundFetch(org)
	},
)

test.each(monthlySafetyCapMeters)(
	'%s at 100 percent of its monthly cap hard-stops new work with the meter, usage, cap, and reset time',
	async (meter) => {
		const org = await seedOrg(`cap-${meter.replaceAll('_', '-')}`)
		const cap = monthlySafetyCapPlanLimits[monthlySafetyCaps[meter].field]
		await setUsage(org, meter, 1)

		const error = await caught(outboundFetch(org))
		expect(isMonthlySafetyCapError(error)).toBe(true)
		if (!isMonthlySafetyCapError(error)) return
		expect(error.details).toMatchObject({
			code: 'monthly_safety_cap_reached',
			meter,
			label: monthlySafetyCaps[meter].label,
			cap,
			month,
			resetAt,
		})
		expect(error.details.current).toBeGreaterThanOrEqual(cap)
		expect(error.message).toContain(meter)
		expect(error.message).toContain(resetAt)
		expect(toMcpEntitlementMetadata(error)).toEqual(error.details)
		expect(toMcpEntitlementMetadata(new Error(error.message))).toEqual(
			error.details,
		)
		const apiError = toApiError(error)
		expect(apiError).toMatchObject({
			status: 429,
			code: 'monthly_safety_cap_reached',
			details: error.details,
		})
	},
)

test('usage under every cap is let through', async () => {
	const org = await seedOrg('cap-under')
	for (const meter of monthlySafetyCapMeters) {
		if (meter === 'tracked_cost_cents') continue
		// Tracked cost sums the other meters, so they sit at 70 percent to keep
		// it under its own cap. Dynamic Worker CPU also counts the customer
		// code CPU row.
		await setUsage(org, meter, meter === 'dynamic_worker_cpu_ms' ? 0.03 : 0.7)
	}
	expect(await caught(outboundFetch(org))).toBeNull()
})

test('with enforcement off for an org, a reached cap is logged and work continues', async () => {
	const org = await seedOrg('cap-observe')
	await env.APP_DB.prepare(
		`INSERT INTO feature_flag_org_overrides (flag_key, org_id, enabled)
		 VALUES ('monthly-safety-cap-enforce', ?, 0)`,
	)
		.bind(ownerIdFromStored(org.stableUserId))
		.run()
	await setUsage(org, 'executes', 1)

	expect(await caught(outboundFetch(org))).toBeNull()
	expect(consoleInfo).toHaveBeenCalledWith(
		'monthly-safety-cap-would-reject',
		expect.stringContaining('"meter":"executes"'),
	)
	expect(consoleWarn).not.toHaveBeenCalledWith(
		'monthly-safety-cap-rejected',
		expect.anything(),
	)
})

test('a reached cap stops every gated entry point, and last month does not count', async () => {
	const org = await seedOrg('cap-surfaces')
	await setUsage(org, 'executes', 3, '2026-11')
	const ownerId = ownerIdFromStored(org.stableUserId)
	const attempts = () => [
		outboundFetch(org),
		consumeExecuteUniqueWorkerDay({
			db: env.APP_DB,
			env,
			userId: ownerId,
			email: org.email,
			workerId: 'worker-a',
			now,
		}),
		assertWithinComputeInclude({ db: env.APP_DB, env, userId: ownerId, now }),
		admitHostedExecuteCall({
			env,
			ownerId,
			email: org.email,
			actorUserId: null,
			now,
		}),
	]
	for (const error of await Promise.all(attempts().map(caught))) {
		expect(isMonthlySafetyCapError(error)).toBe(false)
	}

	const stopped = await seedOrg('cap-surfaces-stopped')
	await setUsage(stopped, 'executes', 1)
	const stoppedId = ownerIdFromStored(stopped.stableUserId)
	const stoppedAttempts = [
		outboundFetch(stopped),
		consumeExecuteUniqueWorkerDay({
			db: env.APP_DB,
			env,
			userId: stoppedId,
			email: stopped.email,
			workerId: 'worker-a',
			now,
		}),
		assertWithinComputeInclude({
			db: env.APP_DB,
			env,
			userId: stoppedId,
			now,
		}),
		admitHostedExecuteCall({
			env,
			ownerId: stoppedId,
			email: stopped.email,
			actorUserId: null,
			now,
		}),
	]
	for (const error of await Promise.all(stoppedAttempts.map(caught))) {
		expect(isMonthlySafetyCapError(error)).toBe(true)
		if (isMonthlySafetyCapError(error)) {
			expect(error.details.meter).toBe('executes')
		}
	}
	// The next month starts clean.
	expect(
		await caught(outboundFetch(stopped, new Date('2027-01-01T00:00:00.000Z'))),
	).toBeNull()
})

test('an admin override raises one org past the cap right away, and only that org', async () => {
	const org = await seedOrg('cap-raised')
	const other = await seedOrg('cap-not-raised')
	await setUsage(org, 'job_runs', 1.5)
	await setUsage(other, 'job_runs', 1.5)
	expect(isMonthlySafetyCapError(await caught(outboundFetch(org)))).toBe(true)

	await applyAdminOrgLimitOverrideChanges({
		db: env.APP_DB,
		audit: {
			appDb: env.APP_DB,
			db: env.APP_DB,
			actorUserId: adminId,
			actorUsername: 'caps-admin',
			credentialKind: null,
			credentialId: null,
		},
		target: { orgId: org.stableUserId },
		changes: [{ key: 'job_runs_safety_cap_per_month', value: 800_000 }],
		reason: 'raised after reaching out',
		now,
	})
	expect(await caught(outboundFetch(org))).toBeNull()
	const error = await caught(outboundFetch(other))
	expect(isMonthlySafetyCapError(error)).toBe(true)
})

function raiseExecuteCap(org: SeededOrg, at: Date, reason: string) {
	return applyAdminOrgLimitOverrideChanges({
		db: env.APP_DB,
		audit: {
			appDb: env.APP_DB,
			db: env.APP_DB,
			actorUserId: adminId,
			actorUsername: 'caps-admin',
			credentialKind: null,
			credentialId: null,
		},
		target: { orgId: org.stableUserId },
		changes: [
			{
				key: 'executes_safety_cap_per_month',
				value: monthlySafetyCapPlanLimits[monthlySafetyCaps.executes.field] * 4,
			},
		],
		reason,
		now: at,
	})
}

test('compute stops when another isolate removes a cached raised cap', async () => {
	const org = await seedOrg('cap-removed')
	await setUsage(org, 'executes', 1.5)
	await raiseExecuteCap(org, now, 'temporary increase')
	const check = () =>
		assertWithinComputeInclude({
			db: env.APP_DB,
			env,
			userId: ownerIdFromStored(org.stableUserId),
			now,
		})
	expect(await caught(check())).toBeNull()
	// A write in another isolate leaves this isolate's entitlement cache warm.
	await env.APP_DB.prepare(
		"DELETE FROM org_limit_overrides WHERE org_id = ? AND limit_key = 'executes_safety_cap_per_month'",
	)
		.bind(org.stableUserId)
		.run()
	expect(isMonthlySafetyCapError(await caught(check()))).toBe(true)
})

test('editing only the reason keeps the prior month cap for late rollups', async () => {
	const org = await seedOrg('cap-reason')
	await raiseExecuteCap(org, now, 'temporary increase')
	await setUsage(org, 'executes', 1.2)
	await raiseExecuteCap(org, new Date('2027-01-01T00:05:00Z'), 'updated reason')
	await recordMonthlySafetyCapCrossings({
		db: env.APP_DB,
		now: new Date('2027-01-01T00:10:00Z'),
	})
	expect(await crossingsFor(org)).toEqual(['executes:25'])
})

async function crossingsFor(org: SeededOrg) {
	const crossings = await listMonthlySafetyCapCrossings({
		db: env.APP_DB,
		includeAcknowledged: true,
		limit: 500,
	})
	return crossings
		.filter((crossing) => crossing.orgId === org.stableUserId)
		.map((crossing) => `${crossing.meter}:${crossing.threshold}`)
}

test.each(monthlySafetyCapMeters)(
	'%s records each of 25, 50, 75, and 100 percent once per month',
	async (meter) => {
		const org = await seedOrg(`cross-${meter.replaceAll('_', '-')}`)
		const own = async () =>
			(await crossingsFor(org)).filter((entry) => entry.startsWith(`${meter}:`))

		await setUsage(org, meter, 0.2)
		await recordMonthlySafetyCapCrossings({ db: env.APP_DB, now })
		expect(await own()).toEqual([])

		await setUsage(org, meter, 0.3)
		await recordMonthlySafetyCapCrossings({ db: env.APP_DB, now })
		await recordMonthlySafetyCapCrossings({ db: env.APP_DB, now })
		expect(await own()).toEqual([`${meter}:25`])

		await setUsage(org, meter, 0.8)
		await recordMonthlySafetyCapCrossings({ db: env.APP_DB, now })
		expect(await own()).toEqual([`${meter}:25`, `${meter}:50`, `${meter}:75`])

		await setUsage(org, meter, 1)
		await recordMonthlySafetyCapCrossings({ db: env.APP_DB, now })
		await recordMonthlySafetyCapCrossings({ db: env.APP_DB, now })
		expect(await own()).toEqual([
			`${meter}:25`,
			`${meter}:50`,
			`${meter}:75`,
			`${meter}:100`,
		])
	},
)

test('a new month records the same thresholds again', async () => {
	const org = await seedOrg('cross-month')
	await setUsage(org, 'executes', 0.5)
	await recordMonthlySafetyCapCrossings({ db: env.APP_DB, now })
	await setUsage(org, 'executes', 0.5, '2027-01')
	const january = new Date('2027-01-15T00:00:00.000Z')
	const first = await recordMonthlySafetyCapCrossings({
		db: env.APP_DB,
		now: january,
	})
	const second = await recordMonthlySafetyCapCrossings({
		db: env.APP_DB,
		now: january,
	})
	expect(first.recorded).toBeGreaterThanOrEqual(2)
	expect(second.recorded).toBe(0)
	const rows = await listMonthlySafetyCapCrossings({
		db: env.APP_DB,
		month: '2027-01',
		includeAcknowledged: true,
		limit: 500,
	})
	expect(
		rows
			.filter((row) => row.orgId === org.stableUserId)
			.map((row) => [row.month, row.threshold]),
	).toEqual([
		['2027-01', 25],
		['2027-01', 50],
	])
})

test('the first day of a month also records crossings for the month that just ended', async () => {
	const org = await seedOrg('cross-month-end')
	await setUsage(org, 'executes', 0.2)
	await recordMonthlySafetyCapCrossings({ db: env.APP_DB, now })
	// The last hour of December lands in the rollups after midnight.
	await setUsage(org, 'executes', 0.3)
	const newYear = new Date('2027-01-01T00:10:00.000Z')
	// An override set after the month ended does not rewrite that month.
	await raiseExecuteCap(
		org,
		new Date('2027-01-01T00:05:00.000Z'),
		'raised in the new month',
	)
	await recordMonthlySafetyCapCrossings({ db: env.APP_DB, now: newYear })
	await recordMonthlySafetyCapCrossings({ db: env.APP_DB, now: newYear })

	const crossings = await listMonthlySafetyCapCrossings({
		db: env.APP_DB,
		month,
		limit: 500,
	})
	expect(
		crossings
			.filter((entry) => entry.orgId === org.stableUserId)
			.map((entry) => [entry.meter, entry.threshold, entry.crossedAt]),
	).toEqual([['executes', 25, newYear.toISOString()]])
})

test.each([
	{
		label: 'edited',
		original: 4_000_000,
		next: 2_000_000,
		usage: 1.2,
		expected: [25],
	},
	{
		label: 'removed',
		original: 4_000_000,
		next: null,
		usage: 1.2,
		expected: [25],
	},
	{
		label: 'ceiling',
		original: 100_000,
		next: null,
		usage: 0.06,
		expected: [25, 50],
	},
	{
		label: 'expired',
		original: 4_000_000,
		next: 4_000_000,
		usage: 0.3,
		expected: [25],
	},
	{
		label: 'unlimited',
		original: 'unlimited',
		next: null,
		usage: 1.2,
		expected: [],
	},
] as const)(
	'late rollups use the month-end execute cap ($label)',
	async ({ label, original, next, usage, expected }) => {
		const org = await seedOrg('snapshot-' + label)
		const change = (
			value: number | 'unlimited' | null,
			at: Date,
			expiresAt: string | null = null,
		) =>
			applyAdminOrgLimitOverrideChanges({
				db: env.APP_DB,
				audit: {
					appDb: env.APP_DB,
					db: env.APP_DB,
					actorUserId: adminId,
					actorUsername: 'caps-admin',
					credentialKind: null,
					credentialId: null,
				},
				target: { orgId: org.stableUserId },
				changes: [{ key: 'executes_safety_cap_per_month', value, expiresAt }],
				reason: label === 'ceiling' ? 'guest_account' : 'month-end test',
				now: at,
			})
		await change(
			original,
			now,
			label === 'expired' ? '2026-12-31T23:00:00.000Z' : null,
		)
		await change(next, new Date('2027-01-01T00:00:00.000Z'))
		if (label === 'edited') {
			await change(null, new Date('2027-01-01T00:01:00.000Z'))
			await change(1_500_000, new Date('2027-01-01T00:02:00.000Z'))
		}
		await setUsage(org, 'executes', usage)
		await recordMonthlySafetyCapCrossings({
			db: env.APP_DB,
			now: new Date('2027-01-01T00:10:00.000Z'),
		})
		expect((await crossingsFor(org)).sort()).toEqual(
			expected.map((percent) => `executes:${percent}`),
		)
	},
)

test('admin primitives: utilization, heavy orgs, and crossings with a cursor and acknowledgement', async () => {
	const heavy = await seedOrg('admin-heavy')
	const light = await seedOrg('admin-light')
	await setUsage(heavy, 'outbound_fetches', 0.9)
	await setUsage(light, 'outbound_fetches', 0.3)
	await env.APP_DB.prepare(
		`INSERT INTO users (
			username, email, password_hash, email_verified_at, stable_user_id
		) VALUES (?, ?, ?, ?, ?)`,
	)
		.bind(
			'caps-admin',
			'caps-admin@example.com',
			'test-password-hash',
			now.toISOString(),
			adminId,
		)
		.run()
	const callerFor = (roles: Array<'admin' | 'user'>) =>
		createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored(adminId),
				email: 'caps-admin@example.com',
				displayName: 'Caps Admin',
				roles,
			},
		})
	for (const capability of [
		adminMonthlySafetyCapUtilizationCapability,
		adminMonthlySafetyCapHeavyOrgsCapability,
		adminMonthlySafetyCapCrossingsListCapability,
		adminMonthlySafetyCapCrossingsAcknowledgeCapability,
	]) {
		await expect(
			assertCallerCanAccessCapability(callerFor(['user']), capability),
		).rejects.toThrow('lacks required role "admin"')
		await assertCallerCanAccessCapability(callerFor(['admin']), capability)
	}
	const ctx = {
		env: { ...env, AUDIT_DB: env.APP_DB } as Env,
		callerContext: callerFor(['admin']),
	} as never

	// The capabilities read the wall clock month, so seed it too.
	const currentMonth = new Date().toISOString().slice(0, 7)
	await setUsage(heavy, 'outbound_fetches', 0.9, currentMonth)
	await setUsage(light, 'outbound_fetches', 0.3, currentMonth)
	await recordMonthlySafetyCapCrossings({ db: env.APP_DB, now: new Date() })

	const { utilization } =
		await adminMonthlySafetyCapUtilizationCapability.handler(
			{ org: `@${heavy.username}` },
			ctx,
		)
	expect(utilization.org).toEqual({
		id: heavy.stableUserId,
		slug: heavy.username,
	})
	expect(utilization.meters.map((entry) => entry.meter)).toEqual([
		...monthlySafetyCapMeters,
	])
	expect(utilization).toMatchObject({
		month: currentMonth,
		highestMeter: 'outbound_fetches',
		highestPercentOfCap: 90,
	})
	expect(
		utilization.meters.find((entry) => entry.meter === 'outbound_fetches'),
	).toMatchObject({
		current: 18_000_000,
		cap: 20_000_000,
		reached: false,
		crossedThresholds: [25, 50, 75],
	})

	const ranked = await adminMonthlySafetyCapHeavyOrgsCapability.handler(
		{ rankBy: 'cap_percent', limit: 100 },
		ctx,
	)
	const rankedIds = ranked.orgs.map((entry) => entry.org.id)
	expect(rankedIds).toContain(heavy.stableUserId)
	expect(rankedIds.indexOf(heavy.stableUserId)).toBeLessThan(
		rankedIds.indexOf(light.stableUserId),
	)
	expect(ranked.orgs.map((entry) => entry.highestPercentOfCap)).toEqual(
		ranked.orgs
			.map((entry) => entry.highestPercentOfCap)
			.toSorted((left, right) => right - left),
	)

	const listMine = async (
		args: Partial<
			Parameters<typeof adminMonthlySafetyCapCrossingsListCapability.handler>[0]
		> = {},
	) => {
		const result = await adminMonthlySafetyCapCrossingsListCapability.handler(
			{
				month: currentMonth,
				minThreshold: 25,
				afterId: 0,
				includeAcknowledged: false,
				limit: 500,
				...args,
			},
			ctx,
		)
		return result.crossings.filter((crossing) =>
			[heavy.stableUserId, light.stableUserId].includes(crossing.org.id),
		)
	}
	const all = await listMine()
	expect(
		all.map((crossing) => [crossing.org.slug, crossing.threshold]),
	).toEqual(
		expect.arrayContaining([
			[heavy.username, 25],
			[heavy.username, 50],
			[heavy.username, 75],
			[light.username, 25],
		]),
	)
	expect(all).toHaveLength(4)
	const immediate = await listMine({ minThreshold: 75 })
	expect(immediate.map((crossing) => crossing.threshold)).toEqual([75])

	// Cursor: nothing new after the last id until a new crossing is recorded.
	const lastId = Math.max(...all.map((crossing) => crossing.id))
	expect(await listMine({ afterId: lastId })).toEqual([])
	await setUsage(heavy, 'outbound_fetches', 1, currentMonth)
	await recordMonthlySafetyCapCrossings({ db: env.APP_DB, now: new Date() })
	const fresh = await listMine({ afterId: lastId })
	expect(fresh.map((crossing) => crossing.threshold)).toEqual([100])

	// Acknowledgement: handled crossings drop out, and repeating is a no-op.
	const ids = all.map((crossing) => crossing.id)
	await expect(
		adminMonthlySafetyCapCrossingsAcknowledgeCapability.handler({ ids }, ctx),
	).resolves.toEqual({ acknowledged: 4 })
	await expect(
		adminMonthlySafetyCapCrossingsAcknowledgeCapability.handler({ ids }, ctx),
	).resolves.toEqual({ acknowledged: 0 })
	expect((await listMine()).map((crossing) => crossing.threshold)).toEqual([
		100,
	])
	expect(await listMine({ includeAcknowledged: true })).toHaveLength(5)
})
