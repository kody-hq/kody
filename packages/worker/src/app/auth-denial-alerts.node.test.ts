import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import {
	consoleWarn,
	silenceExpectedConsoleWarns,
} from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	authDenialBurstTopic,
	loginFailureBurstTopic,
} from './auth-denial-subscription-event.ts'
import type * as authDenialPackageSubscriptions from './auth-denial-package-subscriptions.ts'

beforeEach(() => {
	silenceExpectedConsoleWarns([
		'auth-denial-burst-alerted',
		'auth-denial-burst-quieted',
		'login-failure-burst-alerted',
		'login-failure-alert-notification-failed',
	])
})

const dispatchAuthBurstSubscriptionEvent = vi.fn<
	typeof authDenialPackageSubscriptions.dispatchAuthBurstSubscriptionEvent
>(async () => [])

vi.mock('./auth-denial-package-subscriptions.ts', () => ({
	dispatchAuthBurstSubscriptionEvent: (
		...args: Parameters<
			typeof authDenialPackageSubscriptions.dispatchAuthBurstSubscriptionEvent
		>
	) => dispatchAuthBurstSubscriptionEvent(...args),
}))

const {
	authDenialAlertKvKey,
	checkAuthDenialBurstAndNotify,
	checkLoginFailureBurstAndNotify,
	loginFailureAlertKvKey,
	shouldRunAuthDenialAlertCron,
} = await import('#app/auth-denial-alerts.ts')

const now = new Date('2026-07-25T12:00:00.000Z')
const recent = '2026-07-25T11:58:00.000Z'
const legacyReason = 'unidentified_grant'
const grantReason = 'unidentified_grant:no_user_id'
type AuditRow = {
	action?: string
	reason?: string | null
	ip?: string | null
	email?: string | null
	client?: string | null
	timestamp?: string
	result?: string
	category?: string
}

function rows(count: number, createRow: (index: number) => AuditRow) {
	return Array.from({ length: count }, (_, i) => createRow(i))
}

function createDb(input: number | ReadonlyArray<AuditRow>) {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(
		readFileSync(
			new URL('../../audit-migrations/0001-audit-events.sql', import.meta.url),
			'utf8',
		),
	)
	const insert = sqlite.prepare(`INSERT INTO audit_events
		(category, action, result, reason, ip_hash, email_hash, client_id, timestamp)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
	for (const row of typeof input === 'number'
		? rows(input, () => ({}))
		: input) {
		insert.run(
			row.category ?? 'auth',
			row.action ?? 'mcp_token_rejected',
			row.result ?? 'failure',
			row.reason === undefined ? 'email_unverified' : row.reason,
			row.ip ?? null,
			row.email ?? null,
			row.client ?? null,
			row.timestamp ?? recent,
		)
	}
	return createD1FromSqlite(sqlite)
}

test('auth denial burst alerts stay quiet below threshold, then notify and cool down', async () => {
	expect(
		shouldRunAuthDenialAlertCron(new Date('2026-07-25T12:00:00.000Z')),
	).toBe(true)
	expect(
		shouldRunAuthDenialAlertCron(new Date('2026-07-25T12:05:00.000Z')),
	).toBe(false)

	dispatchAuthBurstSubscriptionEvent.mockClear()
	const quiet = await checkAuthDenialBurstAndNotify({
		env: {
			APP_DB: createDb(10),
			AUDIT_DB: createDb(10),
			APP_BASE_URL: 'https://heykody.dev',
		},
		threshold: 50,
		now,
	})
	expect(quiet).toEqual({ status: 'below_threshold', count: 10 })
	expect(dispatchAuthBurstSubscriptionEvent).not.toHaveBeenCalled()

	consoleWarn.mockImplementation(() => {})
	const kvStore = new Map<string, string>()
	const kv = {
		async get(key: string) {
			return kvStore.get(key) ?? null
		},
		async put(key: string, value: string) {
			kvStore.set(key, value)
		},
	} as unknown as KVNamespace

	const env = {
		APP_DB: createDb(80),
		AUDIT_DB: createDb(80),
		APP_BASE_URL: 'https://heykody.dev/',
		BUNDLE_ARTIFACTS_KV: kv,
	}
	try {
		const first = await checkAuthDenialBurstAndNotify({
			env,
			now,
			threshold: 50,
		})
		expect(first).toEqual({ status: 'notified', count: 80 })
		expect(dispatchAuthBurstSubscriptionEvent).toHaveBeenCalledTimes(1)
		expect(dispatchAuthBurstSubscriptionEvent).toHaveBeenCalledWith({
			env,
			event: expect.objectContaining({
				event: authDenialBurstTopic,
				count: 80,
				threshold: 50,
				window_minutes: 60,
				insights_url:
					'https://heykody.dev/@kody-ops/packages/admin-insights/open',
			}),
		})
		expect(kvStore.get(authDenialAlertKvKey)).toBe(String(now.getTime()))
		expect(consoleWarn).toHaveBeenCalledWith(
			'auth-denial-burst-alerted',
			expect.objectContaining({ count: 80 }),
		)

		const second = await checkAuthDenialBurstAndNotify({
			env,
			now: new Date(now.getTime() + 60_000),
			threshold: 50,
		})
		expect(second).toEqual({ status: 'cooldown', count: 80 })
		expect(dispatchAuthBurstSubscriptionEvent).toHaveBeenCalledTimes(1)
	} finally {
		consoleWarn.mockReset()
	}
})

function alertInput(auditRows: ReadonlyArray<AuditRow>) {
	dispatchAuthBurstSubscriptionEvent.mockClear()
	const get = vi.fn<(key: string) => Promise<string | null>>(async () => null)
	const put = vi.fn<KVNamespace['put']>(async () => {})
	const db = createDb(auditRows)
	return {
		now,
		env: {
			APP_DB: db,
			AUDIT_DB: db,
			APP_BASE_URL: 'https://heykody.dev',
			BUNDLE_ARTIFACTS_KV: { get, put } as unknown as KVNamespace,
		},
		get,
		put,
	}
}

test('groups denials by action and reason and sends only aggregate counts', async () => {
	const input = alertInput([
		...rows(5, () => ({ ip: null, reason: null })),
		...rows(4, () => ({
			ip: 'source-a',
			email: 'account-a',
			client: 'client-a',
			reason: 'role',
		})),
		...rows(3, () => ({
			ip: 'source-a',
			email: 'account-b',
			client: 'client-b',
			reason: 'role',
			action: 'mcp_capability_denied',
		})),
		...rows(2, () => ({ ip: 'source-b', reason: 'permission' })),
		{ ip: 'source-c', reason: 'denied' },
		{ ip: 'source-d', reason: 'no_user' },
		{ ip: 'source-e', reason: 'password_changed' },
		{ result: 'success' },
		{ category: 'oauth' },
		{ action: 'login' },
		{ timestamp: '2026-07-25T10:59:59.999Z' },
	])
	expect(
		await checkAuthDenialBurstAndNotify({ ...input, threshold: 17 }),
	).toEqual({ status: 'notified', count: 17 })
	const event = dispatchAuthBurstSubscriptionEvent.mock.calls[0]?.[0].event
	expect(event).toMatchObject({
		distinct_sources: 5,
		distinct_accounts: 2,
		distinct_clients: 2,
		reasons: [
			{ action: 'mcp_token_rejected', reason: null, count: 5 },
			{ action: 'mcp_token_rejected', reason: 'role', count: 4 },
			{ action: 'mcp_capability_denied', reason: 'role', count: 3 },
			{ action: 'mcp_token_rejected', reason: 'permission', count: 2 },
			{ action: 'mcp_token_rejected', reason: 'denied', count: 1 },
		],
		top_reason: null,
		max_source_count: 7,
		top3_source_share: 14 / 17,
		single_hit_sources: 4,
		null_ip_count: 5,
		pattern: 'few_repeating',
	})
	expect(JSON.stringify(event)).not.toMatch(
		/source-[a-e]|account-[ab]|client-[ab]/,
	)
})

test.each([
	['one_source', rows(50, (i) => ({ ip: i < 25 ? null : `source-${i}` }))],
	['many_one_offs', rows(50, (i) => ({ ip: `source-${i % 25}` }))],
] as const)(
	'labels the %s pattern at the half-total boundary',
	async (pattern, auditRows) => {
		await checkAuthDenialBurstAndNotify(alertInput(auditRows))
		expect(
			dispatchAuthBurstSubscriptionEvent.mock.calls[0]?.[0].event,
		).toMatchObject({ pattern })
	},
)

function dispersed(count: number, reason = grantReason) {
	return rows(count, (i) => ({ ip: `source-${i}`, reason }))
}

test('quiets at the inclusive source, bucket, client and 90% boundaries without touching cooldown', async () => {
	const input = alertInput([
		...dispersed(35, legacyReason),
		...rows(10, (i) => ({
			reason: grantReason,
			client: 'shared-client',
			timestamp: i < 5 ? recent : '2026-07-25T11:54:59.000Z',
		})),
		...rows(5, (i) => ({ ip: `other-source-${i}`, reason: 'role' })),
	])
	expect(await checkAuthDenialBurstAndNotify(input)).toEqual({
		status: 'quieted',
		count: 50,
	})
	expect(dispatchAuthBurstSubscriptionEvent).not.toHaveBeenCalled()
	expect(input.get).not.toHaveBeenCalled()
	expect(input.put).not.toHaveBeenCalled()
	expect(consoleWarn).toHaveBeenCalledWith(
		'auth-denial-burst-quieted',
		expect.objectContaining({
			count: 50,
			max_source_count: 10,
			null_ip_count: 10,
		}),
	)
})

test.each([
	[
		'unidentified ratio',
		[
			...dispersed(44),
			...rows(6, (i) => ({
				ip: `other-${i}`,
				reason: 'unidentified_grant_not_a_subcause',
			})),
		],
	],
	[
		'another reason across both actions',
		[
			...dispersed(90),
			...rows(10, (i) => ({
				ip: `other-${i}`,
				action: i < 5 ? 'mcp_capability_denied' : 'mcp_token_rejected',
				reason: 'role',
			})),
		],
	],
	[
		'hourly source limit',
		[
			...dispersed(39),
			...rows(11, (i) => ({
				ip: 'shared',
				reason: grantReason,
				timestamp: `2026-07-25T11:${46 + i}:00.000Z`,
			})),
		],
	],
	[
		'five-minute source limit in the null-IP bucket',
		[
			...dispersed(44),
			...rows(6, (i) => ({
				reason: grantReason,
				email: `account-${i}`,
				timestamp: `2026-07-25T11:5${i < 3 ? 5 : 9}:00.000Z`,
			})),
		],
	],
	[
		'hourly client limit',
		[
			...dispersed(39),
			...rows(11, (i) => ({
				ip: `client-source-${i}`,
				reason: grantReason,
				client: 'shared-client',
			})),
		],
	],
	['hard ceiling', dispersed(200)],
] as const)('notifies when the %s blocks suppression', async (_, auditRows) => {
	const input = alertInput(auditRows)
	expect(await checkAuthDenialBurstAndNotify(input)).toEqual({
		status: 'notified',
		count: auditRows.length,
	})
	expect(input.put).toHaveBeenCalledWith(
		authDenialAlertKvKey,
		String(now.getTime()),
		expect.anything(),
	)
})

test('login alert watches failures only and uses its own cooldown and topic', async () => {
	const input = alertInput([
		...rows(50, (i) => ({
			action: 'login',
			reason: 'invalid_credentials',
			ip: `source-${i % 8}`,
			email: `account-${i % 2}`,
		})),
		{ action: 'login', result: 'success' },
		{ action: 'login', timestamp: '2026-07-25T10:59:59.999Z' },
		...dispersed(50),
	])
	input.get.mockImplementation(async (key) =>
		key === authDenialAlertKvKey ? String(now.getTime()) : null,
	)
	expect(await checkLoginFailureBurstAndNotify(input)).toEqual({
		status: 'notified',
		count: 50,
	})
	expect(input.get).toHaveBeenCalledExactlyOnceWith(loginFailureAlertKvKey)
	expect(input.put).toHaveBeenCalledExactlyOnceWith(
		loginFailureAlertKvKey,
		String(now.getTime()),
		expect.anything(),
	)
	expect(dispatchAuthBurstSubscriptionEvent.mock.calls[0]?.[0].event).toEqual({
		event: loginFailureBurstTopic,
		count: 50,
		threshold: 50,
		window_minutes: 60,
		insights_url: 'https://heykody.dev/@kody-ops/packages/admin-insights/open',
		observed_at: now.toISOString(),
		distinct_sources: 8,
		distinct_accounts: 2,
		max_source_count: 7,
		top3_source_share: 20 / 50,
	})
	input.get.mockResolvedValue(String(now.getTime()))
	expect(await checkLoginFailureBurstAndNotify(input)).toEqual({
		status: 'cooldown',
		count: 50,
	})
})

test('empty windows stay below threshold and failed dispatches do not write cooldown', async () => {
	const input = alertInput([])
	expect(await checkAuthDenialBurstAndNotify(input)).toEqual({
		status: 'below_threshold',
		count: 0,
	})
	expect(await checkLoginFailureBurstAndNotify(input)).toEqual({
		status: 'below_threshold',
		count: 0,
	})
	expect(input.get).not.toHaveBeenCalled()
	expect(dispatchAuthBurstSubscriptionEvent).not.toHaveBeenCalled()

	const failed = alertInput(rows(50, () => ({ action: 'login' })))
	const error = new Error('dispatch failed')
	dispatchAuthBurstSubscriptionEvent.mockRejectedValueOnce(error)
	expect(await checkLoginFailureBurstAndNotify(failed)).toEqual({
		status: 'skipped',
		reason: 'notify_failed',
	})
	expect(consoleWarn).toHaveBeenCalledWith(
		'login-failure-alert-notification-failed',
		error,
	)
	expect(failed.put).not.toHaveBeenCalled()
})
