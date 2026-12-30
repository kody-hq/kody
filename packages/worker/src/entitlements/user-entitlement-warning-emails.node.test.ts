import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { utcDayKey } from '@kody-internal/shared/date-keys.ts'
import type { EntitlementResource } from '#universal/plans.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import type * as cloudflareEmail from '#app/email/cloudflare-email.ts'

const readAdminEntitlementConsumption = vi.fn()

vi.mock('#worker/admin/entitlement-consumption.ts', () => ({
	readAdminEntitlementConsumption: (...args: Array<unknown>) =>
		readAdminEntitlementConsumption(...args),
	entitlementWarningThreshold: 0.8,
}))

const sendCloudflareEmail = vi.fn<typeof cloudflareEmail.sendCloudflareEmail>(
	async () => ({ ok: true }),
)

vi.mock('#app/email/cloudflare-email.ts', () => ({
	sendCloudflareEmail: (
		...args: Parameters<typeof cloudflareEmail.sendCloudflareEmail>
	) => sendCloudflareEmail(...args),
}))

const {
	listUsersForEntitlementWarningSweep,
	sendEntitlementWarningNow,
	sendUserEntitlementWarningEmails,
	userEntitlementWarningKvKey,
} = await import('#worker/entitlements/user-entitlement-warning-emails.ts')

const stableUserId = ownerIdFromStored('a').repeat(64)

function row(
	resource: EntitlementResource,
	current: number,
	limit: number,
	label = resource.replaceAll('_', ' '),
) {
	return {
		resource,
		label,
		current,
		limit,
		percentOfLimit: current / limit,
		overEightyPercent: current / limit > 0.8,
	}
}

function setConsumption(...rows: Array<ReturnType<typeof row>>) {
	readAdminEntitlementConsumption.mockResolvedValue(rows)
}

function createKv() {
	const store = new Map<string, string>()
	const puts: Array<{
		key: string
		value: string
		options?: { expirationTtl?: number }
	}> = []
	return {
		store,
		puts,
		kv: {
			async get(key: string) {
				return store.get(key) ?? null
			},
			async put(
				key: string,
				value: string,
				options?: { expirationTtl?: number },
			) {
				puts.push({ key, value, options })
				store.set(key, value)
			},
			async delete(key: string) {
				store.delete(key)
			},
		} as unknown as KVNamespace,
	}
}

type TestUser = {
	stable_user_id: string
	org_id: string
	email: string
	plan: string
	stripe_plan: string | null
	entitlement_ladder?: string | null
	stripe_credits_eligible?: number
	admin_credits_eligible?: number
}

function subscriber(email: string, id = stableUserId, orgId = id): TestUser {
	return { ...freeUser(email, id, orgId), stripe_plan: 'standard' }
}

function freeUser(email: string, id = stableUserId, orgId = id): TestUser {
	return {
		stable_user_id: id,
		org_id: orgId,
		email,
		plan: 'free',
		stripe_plan: null,
	}
}

type TestRollup = { metric: string; event_count: number; total_cpu_ms?: number }

function createDb(
	users: Array<TestUser>,
	rollups: Array<TestRollup> = [],
	options: {
		computeUwdUsers?: Array<TestUser>
		computeDorowsUsers?: Array<TestUser>
		computeCpuUsers?: Array<TestUser>
		activeUsers?: Array<TestUser>
		creditBalanceMicroUsd?: number
		usageWarningsEnabled?: boolean
	} = {},
) {
	let boundParams: Array<unknown> = []
	return {
		prepare(query: string) {
			const normalized = query.replace(/\s+/g, ' ').trim().toLowerCase()
			return {
				bind(...params: Array<unknown>) {
					boundParams = params
					return this
				},
				async first<T>() {
					if (normalized.includes('from orgs o where o.id = ?')) {
						const user = users.find((user) => user.org_id === boundParams[0])
						return user
							? ({ ...user, seats: 1, overrides_json: '[]' } as T)
							: null
					}
					if (normalized.includes('select usage_warnings_enabled from orgs')) {
						return options.usageWarningsEnabled === false
							? ({ usage_warnings_enabled: 0 } as T)
							: null
					}
					if (normalized.includes('from credit_wallets')) {
						return {
							balance_micro_usd: options.creditBalanceMicroUsd ?? 0,
						} as T
					}
					if (
						normalized.includes('from users') &&
						(normalized.includes('stable_user_id = ?') ||
							normalized.includes('personal_org_id = ?'))
					) {
						const id = String(boundParams[0] ?? '')
						const user = users.find(
							(row) => row.stable_user_id === id || row.org_id === id,
						)
						return user ? ({ stable_user_id: user.stable_user_id } as T) : null
					}
					return null
				},
				async all<T>() {
					if (
						normalized.includes('from org_memberships') ||
						normalized.includes('join org_memberships')
					) {
						return { results: [] as Array<T> }
					}
					if (
						normalized.includes('from users') &&
						normalized.includes('stable_user_id in')
					) {
						const ids = new Set(
							boundParams.slice(1).map((value) => String(value ?? '')),
						)
						return {
							results: users
								.filter((row) => ids.has(row.stable_user_id))
								.map((row) => ({
									user_id: row.stable_user_id,
									email: row.email,
									org_slug: 'usage-org',
								})) as Array<T>,
						}
					}
					if (
						normalized.includes('from usage_rollups') &&
						normalized.includes('join orgs')
					) {
						if (normalized.includes("metric = 'customer_code_cpu_ms'")) {
							return { results: (options.computeCpuUsers ?? []) as Array<T> }
						}
						if (normalized.includes("metric = 'dynamic_worker_day'")) {
							return {
								results: (options.computeUwdUsers ?? users) as Array<T>,
							}
						}
						if (normalized.includes("metric = 'durable_object_rows_read'")) {
							return {
								results: (options.computeDorowsUsers ?? users) as Array<T>,
							}
						}
						return {
							results: (options.activeUsers ?? users) as Array<T>,
						}
					}
					if (normalized.includes('from usage_rollups')) {
						return { results: rollups as Array<T> }
					}
					return { results: [] }
				},
			}
		},
	} as unknown as D1Database
}

function createEnv(input: {
	users: Array<TestUser>
	kv?: KVNamespace
	rollups?: Array<TestRollup>
	creditBalanceMicroUsd?: number
}) {
	return {
		APP_DB: createDb(input.users, input.rollups, {
			creditBalanceMicroUsd: input.creditBalanceMicroUsd,
		}),
		APP_BASE_URL: 'https://kody.codes/',
		CLOUDFLARE_ACCOUNT_ID: 'acct',
		CLOUDFLARE_API_TOKEN: 'token',
		BUNDLE_ARTIFACTS_KV: input.kv,
	} as unknown as Env
}

function instanceKey(
	kind: 'approaching' | 'reached',
	resource: EntitlementResource,
	now?: Date,
) {
	return userEntitlementWarningKvKey({
		userId: stableUserId,
		kind,
		resource,
		day: now ? utcDayKey(now) : undefined,
	})
}

function computeKey(month: string) {
	return userEntitlementWarningKvKey({
		userId: stableUserId,
		kind: 'approaching',
		resource: 'durable_object_rows_read',
		month,
	})
}

function notified(emailsSent: number, warnedResources: number, users = 1) {
	return {
		status: 'notified',
		emailedUsers: users,
		emailsSent,
		warnedResources,
	}
}

async function sendAt(env: Env, iso: string) {
	sendCloudflareEmail.mockClear()
	return await sendUserEntitlementWarningEmails({ env, now: new Date(iso) })
}

const at = (iso: string) => String(new Date(iso).getTime())

test('user entitlement warnings mail once per entitlement crossing through lifecycle transitions', async () => {
	const now = new Date('2026-07-25T12:00:00.000Z')
	const { kv, store, puts } = createKv()
	const env = createEnv({ users: [subscriber('jelias@example.com')], kv })

	// Daily resources claim per UTC day; stock resources (saved packages) claim
	// without a day and expire on the stock TTL.
	setConsumption(
		row('execute_unique_workers_per_day', 200, 250),
		row('saved_packages', 9, 10),
		row('secrets', 4, 25),
	)
	expect(await sendAt(env, now.toISOString())).toEqual(notified(1, 2))
	expect(sendCloudflareEmail).toHaveBeenCalledTimes(1)
	const approachingPayload = sendCloudflareEmail.mock.calls[0]?.[1] as {
		to: string
		from: string
		html: string
		text: string
	}
	expect(approachingPayload.to).toBe('jelias@example.com')
	expect(approachingPayload.from).toBe('kody@kody.codes')
	expect(approachingPayload.html).toContain(
		'https://kody.codes/@usage-org/-/credits',
	)
	expect(approachingPayload.text).toContain(
		'https://kody.codes/@usage-org/-/usage',
	)
	expect(
		store.get(
			instanceKey('approaching', 'execute_unique_workers_per_day', now),
		),
	).toBe(String(now.getTime()))
	expect(store.get(instanceKey('approaching', 'saved_packages'))).toBe(
		String(now.getTime()),
	)
	expect(
		store.get(instanceKey('reached', 'execute_unique_workers_per_day', now)),
	).toBeUndefined()

	expect(await sendAt(env, '2026-07-25T13:00:00.000Z')).toEqual({
		status: 'no_warnings',
	})
	expect(sendCloudflareEmail).not.toHaveBeenCalled()

	setConsumption(
		row('execute_unique_workers_per_day', 10, 250),
		row('saved_packages', 9, 10),
	)
	expect(await sendAt(env, '2026-07-26T01:00:00.000Z')).toEqual({
		status: 'no_warnings',
	})
	expect(sendCloudflareEmail).not.toHaveBeenCalled()

	const reachedAt = new Date('2026-07-26T03:00:00.000Z')
	setConsumption(
		row('execute_unique_workers_per_day', 250, 250),
		row('outbound_fetches_per_day', 500, 500),
		row('saved_packages', 9, 10),
	)
	expect(await sendAt(env, reachedAt.toISOString())).toEqual(notified(1, 2))
	expect(sendCloudflareEmail).toHaveBeenCalledTimes(1)
	for (const [kind, resource] of [
		['reached', 'execute_unique_workers_per_day'],
		['approaching', 'execute_unique_workers_per_day'],
		['reached', 'outbound_fetches_per_day'],
	] as const) {
		expect(store.get(instanceKey(kind, resource, reachedAt))).toBe(
			String(reachedAt.getTime()),
		)
	}

	expect(await sendAt(env, '2026-07-26T04:00:00.000Z')).toEqual({
		status: 'no_warnings',
	})
	expect(sendCloudflareEmail).not.toHaveBeenCalled()

	const nextUtcDay = new Date('2026-07-27T02:00:00.000Z')
	setConsumption(
		row('execute_unique_workers_per_day', 200, 250),
		row('outbound_fetches_per_day', 500, 500),
		row('saved_packages', 9, 10),
	)
	expect(await sendAt(env, nextUtcDay.toISOString())).toEqual(notified(2, 2))
	expect(sendCloudflareEmail).toHaveBeenCalledTimes(2)
	expect(
		store.get(instanceKey('reached', 'outbound_fetches_per_day', nextUtcDay)),
	).toBe(String(nextUtcDay.getTime()))
	expect(
		store.get(
			instanceKey('approaching', 'execute_unique_workers_per_day', nextUtcDay),
		),
	).toBe(String(nextUtcDay.getTime()))
	expect(
		store.get(
			instanceKey('reached', 'execute_unique_workers_per_day', nextUtcDay),
		),
	).toBeUndefined()

	// Dropping below the threshold clears the claims.
	const clearedAt = new Date('2026-07-27T04:00:00.000Z')
	setConsumption(
		row('execute_unique_workers_per_day', 10, 250),
		row('outbound_fetches_per_day', 0, 500),
		row('saved_packages', 2, 10),
	)
	await sendAt(env, clearedAt.toISOString())
	expect(
		[
			instanceKey('approaching', 'execute_unique_workers_per_day', clearedAt),
			instanceKey('approaching', 'saved_packages'),
			instanceKey('reached', 'outbound_fetches_per_day', clearedAt),
		].filter((key) => store.has(key)),
	).toEqual([])

	// Jumping straight to the limit claims both kinds with one email.
	const jumpedToLimit = '2026-07-27T05:00:00.000Z'
	setConsumption(row('saved_packages', 10, 10))
	expect(await sendAt(env, jumpedToLimit)).toEqual(notified(1, 1))
	expect(sendCloudflareEmail).toHaveBeenCalledTimes(1)
	expect(store.get(instanceKey('reached', 'saved_packages'))).toBe(
		at(jumpedToLimit),
	)
	expect(store.get(instanceKey('approaching', 'saved_packages'))).toBe(
		at(jumpedToLimit),
	)
	expect(
		puts.find((put) => put.key === instanceKey('reached', 'saved_packages'))
			?.options?.expirationTtl,
	).toBe(2_592_000)
	expect(
		puts.find(
			(put) =>
				put.key ===
				instanceKey('approaching', 'execute_unique_workers_per_day', now),
		)?.options?.expirationTtl,
	).toBe(129_600)

	setConsumption(row('saved_packages', 9, 10))
	expect(await sendAt(env, '2026-07-27T06:00:00.000Z')).toEqual({
		status: 'no_warnings',
	})
	expect(sendCloudflareEmail).not.toHaveBeenCalled()
})

test('user entitlement warning infra edges: missing bindings, TTL refresh, KV fail-open', async () => {
	setConsumption(row('execute_unique_workers_per_day', 200, 250))
	const noKv = await sendAt(
		createEnv({ users: [subscriber('user@example.com')] }),
		'2026-08-24T00:00:00.000Z',
	)
	expect(noKv).toEqual({ status: 'skipped', reason: 'no_kv' })
	expect(sendCloudflareEmail).not.toHaveBeenCalled()
	const noConfig = await sendUserEntitlementWarningEmails({
		env: {
			APP_DB: createDb([]),
			BUNDLE_ARTIFACTS_KV: createKv().kv,
		} as unknown as Env,
	})
	expect(noConfig).toEqual({ status: 'skipped', reason: 'no_email_config' })

	// Staying over a stock limit refreshes only the stock claims' TTL.
	const ttl = createKv()
	const ttlEnv = createEnv({
		users: [subscriber('maciek@example.com')],
		kv: ttl.kv,
	})
	setConsumption(
		row('saved_packages', 10, 10),
		row('execute_unique_workers_per_day', 250, 250),
	)
	const ttlNow = '2026-08-24T02:00:00.000Z'
	expect(await sendAt(ttlEnv, ttlNow)).toEqual(notified(1, 2))
	expect(ttl.store.get(instanceKey('reached', 'saved_packages'))).toBe(
		at(ttlNow),
	)
	ttl.puts.length = 0
	const later = '2026-08-24T03:00:00.000Z'
	expect(await sendAt(ttlEnv, later)).toEqual({ status: 'no_warnings' })
	expect(sendCloudflareEmail).not.toHaveBeenCalled()
	expect(ttl.store.get(instanceKey('reached', 'saved_packages'))).toBe(
		at(later),
	)
	expect(ttl.store.get(instanceKey('approaching', 'saved_packages'))).toBe(
		at(later),
	)
	expect(
		ttl.puts.filter(
			(put) => put.key === instanceKey('reached', 'saved_packages'),
		),
	).toEqual([
		{
			key: instanceKey('reached', 'saved_packages'),
			value: at(later),
			options: { expirationTtl: 2_592_000 },
		},
	])
	expect(
		ttl.puts.some((put) => put.key.includes('execute_unique_workers_per_day')),
	).toBe(false)

	// A failed claim write still mails that user (fail open) and does not
	// block other users' claims.
	consoleWarn.mockImplementation(() => {})
	const otherUserId = 'b'.repeat(64)
	const fail = createKv()
	const originalPut = fail.kv.put.bind(fail.kv)
	fail.kv.put = async (
		key: string,
		value: string,
		options?: { expirationTtl?: number },
	) => {
		if (key.includes(stableUserId) && key.includes('saved_packages')) {
			throw new Error('kv write failed')
		}
		return originalPut(key, value, options)
	}
	setConsumption(row('saved_packages', 10, 10))
	const failEnv = createEnv({
		users: [
			subscriber('first@example.com'),
			subscriber('second@example.com', otherUserId),
		],
		kv: fail.kv,
	})
	const failOpenAt = '2026-08-24T04:00:00.000Z'
	expect(await sendAt(failEnv, failOpenAt)).toEqual(notified(2, 2, 2))
	expect(sendCloudflareEmail).toHaveBeenCalledTimes(2)
	expect(
		fail.store.get(instanceKey('reached', 'saved_packages')),
	).toBeUndefined()
	expect(
		fail.store.get(
			userEntitlementWarningKvKey({
				userId: otherUserId,
				kind: 'reached',
				resource: 'saved_packages',
			}),
		),
	).toBe(at(failOpenAt))
	expect(consoleWarn).toHaveBeenCalledWith(
		'user-entitlement-warning-claim-failed',
		expect.objectContaining({ kind: 'reached', resource: 'saved_packages' }),
	)
})

const emptyWalletProUser = {
	stable_user_id: stableUserId,
	org_id: stableUserId,
	email: 'compute@example.com',
	plan: 'free',
	stripe_plan: 'pro',
	entitlement_ladder: 'public',
	stripe_credits_eligible: 1,
} satisfies TestUser

test('compute include crossings mail an empty Pro wallet per UTC month, worded as include used (never >100%)', async () => {
	setConsumption()
	const { kv, store } = createKv()
	const rowsReadEnv = createEnv({
		users: [emptyWalletProUser],
		kv,
		rollups: [
			{ metric: 'durable_object_rows_read', event_count: 4_500_000_000 },
		],
	})

	const july = '2026-07-25T12:00:00.000Z'
	expect(await sendAt(rowsReadEnv, july)).toEqual(notified(1, 1))
	const approaching = sendCloudflareEmail.mock.calls[0]?.[1] as {
		subject: string
		text: string
	}
	expect(approaching.subject).toBe('80% of monthly included rows read used')
	expect(approaching.text).toContain(
		'4,500,000,000 / 5,000,000,000 rows read ($0.002 per million rows read from credits past the include)',
	)
	expect(approaching.text).toContain(
		'runs stop at the applicable limit without credits',
	)
	expect(store.get(computeKey('2026-07'))).toBe(at(july))

	await sendAt(
		createEnv({
			users: [emptyWalletProUser],
			kv,
			rollups: [{ metric: 'dynamic_worker_day', event_count: 3_600 }],
		}),
		'2026-07-25T13:00:00.000Z',
	)
	expect(sendCloudflareEmail).toHaveBeenCalledTimes(1)
	const reached = sendCloudflareEmail.mock.calls[0]?.[1] as {
		subject: string
		text: string
		html: string
	}
	expect(reached.subject).toBe(
		"You've used your monthly included unique worker-days",
	)
	expect(reached.text).toContain(
		'3,600 / 2,000 unique worker-days ($0.004 each from credits past the include)',
	)
	expect(reached.text).toContain(
		'runs stop at the applicable limit without credits',
	)
	for (const body of [reached.text, reached.html]) {
		expect(body).not.toMatch(/\b(?:1(?:0[1-9]|[1-9]\d)|[2-9]\d\d|\d{4,})%/)
	}

	// Compute claims are scoped to the UTC month: August warns again.
	expect(await sendAt(rowsReadEnv, '2026-08-02T12:00:00.000Z')).toEqual(
		notified(1, 1),
	)
	expect(store.has(computeKey('2026-08'))).toBe(true)
})

test('an extra CPU candidate gets the monthly check without a full entitlement scan', async () => {
	setConsumption()
	const users = [emptyWalletProUser]
	const env = createEnv({ users, kv: createKv().kv })
	env.APP_DB = createDb(
		users,
		[
			{
				metric: 'customer_code_cpu_ms',
				event_count: 1,
				total_cpu_ms: 41_000_000,
			},
		],
		{
			computeCpuUsers: users,
			computeUwdUsers: [],
			computeDorowsUsers: [],
			activeUsers: [],
		},
	)
	readAdminEntitlementConsumption.mockClear()
	expect(await sendAt(env, '2026-07-25T12:00:00.000Z')).toEqual(notified(1, 1))
	expect(readAdminEntitlementConsumption).not.toHaveBeenCalled()
	expect(sendCloudflareEmail.mock.calls[0]?.[1]).toMatchObject({
		subject: '80% of monthly included CPU time used',
		text: expect.stringContaining('CPU time: 41,000,000 / 50,000,000 CPU-ms'),
	})
})

test('CPU tail counts and platform CPU cannot trigger a customer warning', async () => {
	setConsumption()
	const env = createEnv({
		users: [emptyWalletProUser],
		kv: createKv().kv,
		rollups: [
			{
				metric: 'customer_code_cpu_ms',
				event_count: 60_000_000,
				total_cpu_ms: 50_000,
			},
			{
				metric: 'capability_proxy_cpu',
				event_count: 1,
				total_cpu_ms: 90_000_000,
			},
		],
	})
	expect(await sendAt(env, '2026-07-25T12:00:00.000Z')).toEqual({
		status: 'no_warnings',
	})
	expect(sendCloudflareEmail).not.toHaveBeenCalled()
})

test('funded Pro receives both compute thresholds and wallet exhaustion does not reclaim them', async () => {
	setConsumption()
	const { kv, store } = createKv()
	const grantedPro = {
		...emptyWalletProUser,
		plan: 'pro',
		stripe_plan: null,
		stripe_credits_eligible: 0,
		admin_credits_eligible: 1,
	}
	const env = (
		days: number,
		rows: number,
		cpuMs: number,
		creditBalanceMicroUsd = 20_000_000,
	) =>
		createEnv({
			users: [grantedPro],
			kv,
			creditBalanceMicroUsd,
			rollups: [
				{ metric: 'dynamic_worker_day', event_count: days },
				{ metric: 'durable_object_rows_read', event_count: rows },
				{ metric: 'customer_code_cpu_ms', event_count: 1, total_cpu_ms: cpuMs },
			],
		})
	const approaching = env(1_600, 4_000_000_000, 40_000_000)
	const reached = env(2_000, 5_000_000_000, 50_000_000)
	expect(
		await sendAt(env(1_599, 3_999_999_999, 39_999_999), '2026-07-25T11:00:00Z'),
	).toEqual({
		status: 'no_warnings',
	})
	const approachingAt = '2026-07-25T12:00:00Z'
	expect(await sendAt(approaching, approachingAt)).toEqual(notified(1, 3))
	expect(sendCloudflareEmail.mock.calls[0]?.[1]).toMatchObject({
		subject: '80% of monthly includes used on multiple meters',
		text: expect.stringContaining('runs can continue on prepaid credits'),
	})
	expect(await sendAt(approaching, '2026-07-25T13:00:00Z')).toEqual({
		status: 'no_warnings',
	})
	const reachedAt = '2026-07-25T14:00:00Z'
	expect(await sendAt(reached, reachedAt)).toEqual(notified(1, 3))
	const email = sendCloudflareEmail.mock.calls[0]?.[1]
	expect(email?.subject).toBe('Monthly usage now draws from prepaid credits')
	expect(email?.text).toContain(
		'2,000 / 2,000 unique worker-days ($0.004 each from credits past the include)',
	)
	expect(email?.text).toContain('5,000,000,000 / 5,000,000,000 rows read')
	expect(email?.text).toContain('$0.04 per million CPU-ms')
	expect(email?.text).toContain('Balance: $20.00')
	for (const resource of [
		'unique_worker_days',
		'durable_object_rows_read',
		'customer_code_cpu_ms',
	] as const) {
		for (const kind of ['approaching', 'reached'] as const) {
			const key = userEntitlementWarningKvKey({
				userId: stableUserId,
				kind,
				resource,
				month: '2026-07',
			})
			expect(store.has(key)).toBe(true)
		}
	}
	for (const [hour, balance] of [
		[15, 19_000_000],
		[16, 0],
		[17, 20_000_000],
	]) {
		expect(
			await sendAt(
				env(2_010, 5_000_000_001, 50_000_001, balance),
				`2026-07-25T${hour}:00:00Z`,
			),
		).toEqual({
			status: 'no_warnings',
		})
		expect(sendCloudflareEmail).not.toHaveBeenCalled()
	}
})

test('Free and other wallet-less plans never get compute include emails; Free skips activity warnings in both paths', async () => {
	setConsumption()
	const now = '2026-07-25T12:00:00.000Z'
	for (const [user, creditBalanceMicroUsd] of [
		[freeUser('free@example.com'), 0],
		[{ ...emptyWalletProUser, stripe_credits_eligible: 0 }, 20_000_000],
		[
			{
				stable_user_id: stableUserId,
				org_id: stableUserId,
				email: 'retired@example.com',
				plan: 'standard',
				stripe_plan: 'standard',
				entitlement_ladder: 'legacy',
			},
			0,
		],
	] as const) {
		const { kv, store } = createKv()
		for (const [days, rows] of [
			[1_600, 4_000_000_000],
			[517, 900_000_000_000],
		] as const) {
			const result = await sendAt(
				createEnv({
					users: [user],
					kv,
					rollups: [
						{ metric: 'dynamic_worker_day', event_count: days },
						{ metric: 'durable_object_rows_read', event_count: rows },
						{
							metric: 'customer_code_cpu_ms',
							event_count: 1,
							total_cpu_ms: 250_000_000,
						},
					],
					creditBalanceMicroUsd,
				}),
				now,
			)
			expect({ email: user.email, result }).toEqual({
				email: user.email,
				result: { status: 'no_warnings' },
			})
			expect(sendCloudflareEmail).not.toHaveBeenCalled()
			expect([...store.keys()]).toEqual([])
		}
	}

	setConsumption(
		row('execute_unique_workers_per_day', 150, 150, 'Execute calls'),
	)
	const result = await sendAt(
		createEnv({
			users: [freeUser('free-execute@example.com')],
			kv: createKv().kv,
			rollups: [{ metric: 'dynamic_worker_day', event_count: 517 }],
		}),
		now,
	)
	expect(result).toEqual({ status: 'no_warnings' })
	expect(sendCloudflareEmail).not.toHaveBeenCalled()
})

test.each([
	'execute_unique_workers_per_day',
	'job_runs_per_day',
	'automation_invocations_per_day',
] as const)(
	'Free skips retired %s at both thresholds in both paths',
	async (resource) => {
		const now = new Date('2026-07-25T12:00:00.000Z')
		const env = createEnv({
			users: [freeUser('free@example.com')],
			kv: createKv().kv,
		})
		for (const kind of ['approaching', 'reached'] as const) {
			const warning = row(resource, kind === 'approaching' ? 80 : 100, 100)
			setConsumption(warning)
			expect(await sendAt(env, now.toISOString())).toEqual({
				status: 'no_warnings',
			})
			expect(
				await sendEntitlementWarningNow({
					env,
					ownerId: ownerIdFromStored(stableUserId),
					kind,
					warning,
					now,
				}),
			).toBe(false)
			expect(sendCloudflareEmail).not.toHaveBeenCalled()
		}
	},
)

test.each([
	'outbound_fetches_per_day',
	'email_sends_per_day',
	'email_receives_per_day',
	'stored_email_messages',
	'storage_bytes',
	'saved_packages',
	'secrets',
	'concurrent_workflows',
] as const)(
	'Free mails only at the %s ceiling and deduplicates hourly and immediate paths',
	async (resource) => {
		const now = new Date('2026-07-25T12:00:00.000Z')
		const env = createEnv({
			users: [freeUser('free@example.com')],
			kv: createKv().kv,
		})
		const approaching = row(resource, 85, 100)
		const reached = row(resource, 100, 100)
		const immediate = (
			kind: 'approaching' | 'reached',
			warning: ReturnType<typeof row>,
		) =>
			sendEntitlementWarningNow({
				env,
				ownerId: ownerIdFromStored(stableUserId),
				kind,
				warning,
				now,
			})
		setConsumption(approaching)
		expect(await sendAt(env, now.toISOString())).toEqual({
			status: 'no_warnings',
		})
		expect(await immediate('approaching', approaching)).toBe(false)
		expect(sendCloudflareEmail).not.toHaveBeenCalled()
		setConsumption(reached, row('job_runs_per_day', 100, 100))
		expect(await sendAt(env, now.toISOString())).toEqual(notified(1, 1))
		expect(await immediate('reached', reached)).toBe(false)
		expect(sendCloudflareEmail).toHaveBeenCalledTimes(1)
		// Re-arm the reached warning when usage drops below the ceiling.
		setConsumption(approaching)
		expect(await sendAt(env, now.toISOString())).toEqual({
			status: 'no_warnings',
		})
		expect(await immediate('reached', reached)).toBe(true)
		expect(sendCloudflareEmail).toHaveBeenCalledTimes(1)
		setConsumption(reached)
		expect(await sendAt(env, now.toISOString())).toEqual({
			status: 'no_warnings',
		})
	},
)

test('warning sweep consumption uses personal org id when distinct from person id', async () => {
	const personId = ownerIdFromStored('person-distinct').repeat(4).slice(0, 64)
	const orgId = ownerIdFromStored('org-distinct').repeat(4).slice(0, 64)
	expect(personId).not.toBe(orgId)
	setConsumption(row('saved_packages', 9, 10))
	const { kv } = createKv()
	const result = await sendUserEntitlementWarningEmails({
		env: createEnv({
			users: [subscriber('distinct@example.com', personId, orgId)],
			kv,
			rollups: [{ metric: 'execute', event_count: 10 }],
		}),
		now: new Date('2026-07-25T12:00:00.000Z'),
	})
	expect(result).toMatchObject({ status: 'notified' })
	expect(readAdminEntitlementConsumption.mock.calls[0]?.[0]).toMatchObject({
		usageUserId: orgId,
	})
})

test('compute warning sweep ranks each monthly meter separately and reserves compute candidates before the global cap', async () => {
	const sweepUser = (id: string, email: string) => {
		const stable = `${id}:${'x'.repeat(64)}`.slice(0, 64)
		return {
			stable_user_id: stable,
			org_id: stable,
			email,
			plan: 'free',
			stripe_plan: null,
			entitlement_ladder: 'public',
		}
	}
	const now = new Date('2026-08-02T12:00:00.000Z')

	const separate = await listUsersForEntitlementWarningSweep(
		createDb([], [], {
			activeUsers: [],
			computeUwdUsers: [sweepUser('worker', 'worker@example.com')],
			computeDorowsUsers: [sweepUser('dorows', 'dorows@example.com')],
			computeCpuUsers: [sweepUser('cpu', 'cpu@example.com')],
		}),
		now,
	)
	expect(separate.map((row) => row.org_id.split(':')[0]).sort()).toEqual([
		'cpu',
		'dorows',
		'worker',
	])

	const capped = await listUsersForEntitlementWarningSweep(
		createDb([], [], {
			activeUsers: Array.from({ length: 100 }, (_, index) =>
				sweepUser(`active-${index}`, `active-${index}@example.com`),
			),
			computeUwdUsers: [sweepUser('compute', 'compute-reserved@example.com')],
			computeDorowsUsers: [],
		}),
		now,
	)
	expect(capped).toHaveLength(100)
	expect(capped.some((row) => row.org_id.startsWith('compute:'))).toBe(true)
})

test('a full CPU group never delays the original 100 checks or adds full stock scans', async () => {
	const group = (name: string, count: number) =>
		Array.from({ length: count }, (_, i) =>
			subscriber(`${name}-${i}@example.com`, `${name}-${i}`),
		)
	const workers = group('workers', 40)
	const reads = group('reads', 40)
	const cpu = group('cpu', 40)
	const active = group('active', 20)
	const db = createDb([], [], {
		computeUwdUsers: workers,
		computeDorowsUsers: reads,
		computeCpuUsers: cpu,
		activeUsers: [...active, ...cpu],
	})
	const seen = new Set<string>()
	for (const hour of [12, 13]) {
		const rows = await listUsersForEntitlementWarningSweep(
			db,
			new Date(Date.UTC(2026, 7, 2, hour)),
		)
		const ids = new Set<string>(rows.map((row) => row.org_id))
		expect(rows).toHaveLength(140)
		expect(ids.size).toBe(140)
		expect(
			rows.filter((row) => row.computeOnly).map((row) => row.org_id),
		).toEqual(cpu.map((row) => row.org_id))
		expect(cpu.every((row) => ids.has(row.org_id))).toBe(true)
		for (const id of ids) seen.add(id)
	}
	expect(seen.size).toBe(140)

	const overlapping = createDb([], [], {
		computeUwdUsers: workers,
		computeDorowsUsers: reads,
		computeCpuUsers: workers,
		activeUsers: active,
	})
	const rows = await listUsersForEntitlementWarningSweep(
		overlapping,
		new Date(Date.UTC(2026, 7, 2, 13)),
	)
	expect(rows.filter((row) => row.computeOnly)).toHaveLength(0)
	expect(new Set(rows.map((row) => row.org_id)).size).toBe(100)
	expect(rows).toHaveLength(100)
})

test('an immediate execute warning mails once and the hourly sweep then skips the same crossing', async () => {
	const now = new Date('2026-07-25T12:00:00.000Z')
	const { kv, store } = createKv()
	const env = createEnv({ users: [subscriber('jelias@example.com')], kv })
	const warning = row('execute_unique_workers_per_day', 120, 150)
	sendCloudflareEmail.mockClear()
	const sendNow = () =>
		sendEntitlementWarningNow({
			env,
			ownerId: ownerIdFromStored(stableUserId),
			kind: 'approaching',
			warning,
			now,
		})
	expect(await sendNow()).toBe(true)
	expect(sendCloudflareEmail).toHaveBeenCalledTimes(1)
	expect(
		store.has(
			instanceKey('approaching', 'execute_unique_workers_per_day', now),
		),
	).toBe(true)
	expect(await sendNow()).toBe(false)

	setConsumption(warning)
	expect(await sendAt(env, now.toISOString())).toEqual({
		status: 'no_warnings',
	})
	expect(sendCloudflareEmail).not.toHaveBeenCalled()
})

test('an org that turned usage warnings off gets no warning email', async () => {
	const now = new Date('2026-07-25T12:00:00.000Z')
	const { kv, store } = createKv()
	const env = {
		...createEnv({ users: [subscriber('jelias@example.com')], kv }),
	} as Env
	env.APP_DB = createDb([subscriber('jelias@example.com')], [], {
		usageWarningsEnabled: false,
	})
	sendCloudflareEmail.mockClear()
	expect(
		await sendEntitlementWarningNow({
			env,
			ownerId: ownerIdFromStored(stableUserId),
			kind: 'approaching',
			warning: row('execute_unique_workers_per_day', 120, 150),
			now,
		}),
	).toBe(false)
	expect(sendCloudflareEmail).not.toHaveBeenCalled()
	expect(
		store.has(
			instanceKey('approaching', 'execute_unique_workers_per_day', now),
		),
	).toBe(false)
})

test('a single D1 read failure does not interrupt warnings for other users', async () => {
	const failingOrg = ownerIdFromStored('failing-org').repeat(4).slice(0, 64)
	const healthyOrg = ownerIdFromStored('healthy-org').repeat(4).slice(0, 64)
	const { kv } = createKv()
	const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
	readAdminEntitlementConsumption.mockImplementation(
		async ({ usageUserId }) => {
			if (usageUserId === failingOrg) {
				throw new Error('D1_ERROR: D1 DB is overloaded.')
			}
			return [row('saved_packages', 9, 10)]
		},
	)
	try {
		const result = await sendUserEntitlementWarningEmails({
			env: createEnv({
				users: [
					subscriber('failing@example.com', failingOrg, failingOrg),
					subscriber('healthy@example.com', healthyOrg, healthyOrg),
				],
				kv,
			}),
			now: new Date('2026-07-25T12:00:00.000Z'),
		})
		expect(result).toEqual({
			status: 'notified',
			emailedUsers: 1,
			emailsSent: 1,
			warnedResources: 1,
		})
		expect(sendCloudflareEmail).toHaveBeenCalledTimes(1)
		expect(warnSpy).toHaveBeenCalledWith(
			'user-entitlement-warning-user-failed',
			{
				orgId: failingOrg,
				impact: 'skipped entitlement warning check for org in this sweep',
				error: 'D1_ERROR: D1 DB is overloaded.',
			},
		)
	} finally {
		warnSpy.mockRestore()
	}
})

test('when every candidate fails, the entitlement warning sweep throws instead of returning no_warnings', async () => {
	const failingOrg = ownerIdFromStored('all-fail-org').repeat(4).slice(0, 64)
	const { kv } = createKv()
	const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
	readAdminEntitlementConsumption.mockRejectedValue(
		new Error('D1_ERROR: D1 DB is overloaded.'),
	)
	try {
		await expect(
			sendUserEntitlementWarningEmails({
				env: createEnv({
					users: [subscriber('all-fail@example.com', failingOrg, failingOrg)],
					kv,
				}),
				now: new Date('2026-07-25T12:00:00.000Z'),
			}),
		).rejects.toThrow(/D1 DB is overloaded/)
	} finally {
		warnSpy.mockRestore()
	}
})
