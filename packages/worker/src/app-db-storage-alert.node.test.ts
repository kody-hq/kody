import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import {
	appDbStorageAlertCooldownMinutes,
	checkD1StorageAndAlert,
} from '#worker/app-db-storage-alert.ts'

const dispatch = vi.hoisted(() => vi.fn())
vi.mock('#worker/package-invocations/admin-package-subscriptions.ts', () => ({
	dispatchAdminPackageSubscriptionEvent: dispatch,
}))

const now = new Date('2026-12-01T00:30:00.000Z')

beforeEach(() => {
	dispatch.mockReset()
	dispatch.mockResolvedValue([new Response(null, { status: 200 })])
})

function kv() {
	const store = new Map<string, string>()
	return {
		store,
		get: vi.fn(async (key: string) => store.get(key) ?? null),
		put: vi.fn(async (key: string, value: string) => {
			store.set(key, value)
		}),
	}
}

function dbOfSize(size: number | null, queries: Array<string> = []) {
	return {
		prepare(query: string) {
			queries.push(query)
			return {
				async all() {
					return { meta: { size_after: size } }
				},
			}
		},
	} as unknown as D1Database
}

function env(size: number | null, store = kv(), queries: Array<string> = []) {
	return {
		APP_DB: dbOfSize(size, queries),
		AUDIT_DB: dbOfSize(null),
		BUNDLE_ARTIFACTS_KV: store,
		APP_BASE_URL: 'https://example.com',
	} as unknown as Parameters<typeof checkD1StorageAndAlert>[0]['env']
}

test.each([
	['APP_DB', 1_999_999_999, null],
	['APP_DB', 2_000_000_000, '2gb'],
	['APP_DB', 3_999_999_999, '2gb'],
	['APP_DB', 4_000_000_000, '4gb'],
	['AUDIT_DB', 3_999_999_999, null],
	['AUDIT_DB', 4_000_000_000, '4gb'],
	['AUDIT_DB', 6_000_000_000, '6gb'],
	['AUDIT_DB', 8_000_000_000, '8gb'],
	['AUDIT_DB', 9_000_000_000, '9gb'],
] as const)(
	'%s at %i uses only metadata even when firing',
	async (database, size, level) => {
		const queries: Array<string> = []
		const bindings = env(null)
		bindings[database] = dbOfSize(size, queries)
		await expect(
			checkD1StorageAndAlert({ env: bindings, database, now }),
		).resolves.toMatchObject({
			level,
			status: level ? 'notified' : 'below_threshold',
		})
		expect(queries).toEqual(['SELECT 1 AS ok'])
		expect(dispatch).toHaveBeenCalledTimes(level ? 1 : 0)
	},
)

test('both databases notify independently with headroom and actions but no table scan', async () => {
	const bindings = env(4_200_000_000)
	bindings.AUDIT_DB = dbOfSize(4_200_000_000)
	for (const database of ['APP_DB', 'AUDIT_DB'] as const) {
		await checkD1StorageAndAlert({ env: bindings, database, now })
	}
	expect(dispatch).toHaveBeenCalledTimes(2)
	const [app, audit] = dispatch.mock.calls.map(([input]) => input.getParams())
	expect(app.card.idempotencyKey).toBe('ops-alert-app_db_storage-4gb')
	expect(app.card.body).toContain('adminAppDbStorageReport off peak')
	expect(audit.card.idempotencyKey).toBe('ops-alert-audit_db_storage-4gb')
	expect(audit.card.title).toBe('AUDIT_DB storage over 4.00 GB: 4.20 GB')
	expect(audit.card.priority).toBe(1)
	expect(audit.card.body).toContain('Preserve organization audit history')
	expect(audit.card.body).toContain('5.80 GB until the D1 database limit')
	expect(audit.details).toMatchObject({
		threshold_bytes: 4_000_000_000,
		total_bytes: 4_200_000_000,
		d1_remaining_bytes: 5_800_000_000,
	})
})

test('failed delivery starts no cooldown and the audit database can escalate immediately', async () => {
	const bindings = env(null)
	const check = () =>
		checkD1StorageAndAlert({ env: bindings, database: 'AUDIT_DB', now })
	bindings.AUDIT_DB = dbOfSize(6_570_000_000)
	consoleWarn.mockImplementation(() => {})
	dispatch.mockResolvedValueOnce([])
	await expect(check()).resolves.toMatchObject({ status: 'notify_failed' })
	expect(consoleWarn).toHaveBeenCalledWith(
		expect.stringContaining('ops-alert-notification-failed'),
		'audit_db_storage',
	)
	await expect(check()).resolves.toMatchObject({
		status: 'notified',
		level: '6gb',
	})
	await expect(check()).resolves.toMatchObject({ status: 'cooldown' })
	bindings.AUDIT_DB = dbOfSize(8_050_000_000)
	await expect(check()).resolves.toMatchObject({
		status: 'notified',
		level: '8gb',
	})
})

test('a stable size files one card per threshold and waits out the cooldown', async () => {
	const store = kv()
	await expect(
		checkD1StorageAndAlert({
			database: 'APP_DB',
			env: env(1_500_000_000, store),
			now,
		}),
	).resolves.toEqual({
		status: 'below_threshold',
		totalBytes: 1_500_000_000,
		level: null,
	})
	expect(dispatch).not.toHaveBeenCalled()

	await expect(
		checkD1StorageAndAlert({
			database: 'APP_DB',
			env: env(2_100_000_000, store),
			now,
		}),
	).resolves.toEqual({
		status: 'notified',
		totalBytes: 2_100_000_000,
		level: '2gb',
	})
	expect(dispatch).toHaveBeenCalledTimes(1)
	expect(dispatch.mock.calls[0]![0]).toMatchObject({ topic: 'ops.alert' })
	expect(store.put).toHaveBeenCalledWith(
		'ops-alert:v1:app_db_storage:2gb',
		String(now.getTime()),
		{ expirationTtl: appDbStorageAlertCooldownMinutes * 60 },
	)

	await expect(
		checkD1StorageAndAlert({
			database: 'APP_DB',
			env: env(2_100_000_000, store),
			now,
		}),
	).resolves.toMatchObject({ status: 'cooldown', level: '2gb' })
	expect(dispatch).toHaveBeenCalledTimes(1)

	await expect(
		checkD1StorageAndAlert({
			database: 'APP_DB',
			env: env(4_050_000_000, store),
			now,
		}),
	).resolves.toMatchObject({ status: 'notified', level: '4gb' })
	expect(dispatch).toHaveBeenCalledTimes(2)
})

test('the lane skips when D1 reports no size and never writes APP_DB', async () => {
	const store = kv()
	await expect(
		checkD1StorageAndAlert({ database: 'APP_DB', env: env(null, store), now }),
	).resolves.toEqual({ status: 'skipped', reason: 'size_unavailable' })
	expect(store.put).not.toHaveBeenCalled()
	expect(dispatch).not.toHaveBeenCalled()
})

test('below the threshold or in the cooldown the lane reads only the size, never the tables', async () => {
	const store = kv()
	const queries: Array<string> = []
	await expect(
		checkD1StorageAndAlert({
			database: 'APP_DB',
			env: env(1_500_000_000, store, queries),
			now,
		}),
	).resolves.toMatchObject({ status: 'below_threshold' })
	expect(queries).toEqual(['SELECT 1 AS ok'])

	await checkD1StorageAndAlert({
		database: 'APP_DB',
		env: env(2_100_000_000, store),
		now,
	})
	queries.length = 0
	await expect(
		checkD1StorageAndAlert({
			database: 'APP_DB',
			env: env(2_100_000_000, store, queries),
			now,
		}),
	).resolves.toMatchObject({ status: 'cooldown' })
	expect(queries).toEqual(['SELECT 1 AS ok'])
})
