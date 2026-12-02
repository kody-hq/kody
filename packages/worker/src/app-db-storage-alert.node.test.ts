import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import {
	appDbStorageAlertCooldownMinutes,
	appDbStorageAlertLevel,
	buildAppDbStorageAlertEvent,
	checkAppDbStorageAndAlert,
} from '#worker/app-db-storage-alert.ts'
import { readAppDbStorageReport } from '#worker/app-db-storage.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'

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

// Production D1 reports `meta.size_after`; the sqlite facade does not.
function appDbOfSize(sizeBytes: number | null, queries: Array<string> = []) {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE credential_attribution_log (day TEXT NOT NULL, note TEXT);
		INSERT INTO credential_attribution_log VALUES ('2026-11-30', 'abc');
	`)
	const base = createD1FromSqlite(sqlite)
	return {
		...base,
		prepare(query: string) {
			queries.push(query.replace(/\s+/g, ' ').trim())
			const statement = base.prepare(query)
			return {
				...statement,
				async all<T>() {
					const result = await statement.all<T>()
					return sizeBytes === null
						? result
						: { ...result, meta: { ...result.meta, size_after: sizeBytes } }
				},
			}
		},
	} as unknown as D1Database
}

function env(
	sizeBytes: number | null,
	store = kv(),
	queries: Array<string> = [],
) {
	return {
		APP_DB: appDbOfSize(sizeBytes, queries),
		BUNDLE_ARTIFACTS_KV: store,
		APP_BASE_URL: 'https://example.com',
	} as unknown as Parameters<typeof checkAppDbStorageAndAlert>[0]['env']
}

test('alert levels trip at 2 GB and 4 GB, before the 4.5 GB DR refusal', () => {
	expect(appDbStorageAlertLevel(1_999_999_999)).toBeNull()
	expect(appDbStorageAlertLevel(2_000_000_000)).toBe('2gb')
	expect(appDbStorageAlertLevel(3_999_999_999)).toBe('2gb')
	expect(appDbStorageAlertLevel(4_000_000_000)).toBe('4gb')
	expect(appDbStorageAlertLevel(4_600_000_000)).toBe('4gb')
})

test('the card says the size, the threshold, the largest tables, and the first action', async () => {
	const report = await readAppDbStorageReport({
		db: appDbOfSize(4_200_000_000),
		now,
	})
	const event = buildAppDbStorageAlertEvent({
		report: { ...report, totalBytes: 4_200_000_000 },
		level: '4gb',
		now,
	})
	expect(event.alert).toBe('app_db_storage')
	expect(event.card.idempotencyKey).toBe('ops-alert-app_db_storage-4gb')
	expect(event.card.title).toBe('APP_DB storage over 4.00 GB: 4.20 GB')
	expect(event.card.priority).toBe(1)
	const body = event.card.body
	expect(body).toContain('Threshold: 4.00 GB (4000000000 bytes).')
	expect(body).toContain('Current value: 4.20 GB (4200000000 bytes).')
	expect(body).toContain('0.30 GB of headroom left (93.3% used)')
	expect(body).toMatch(/- credential_attribution_log: 0\.00 GB/u)
	expect(body).toContain(
		'First thing to do: Act now: disaster recovery refuses APP_DB backups at 4.5 GB.',
	)
})

test('a stable size files one card per threshold and waits out the cooldown', async () => {
	const store = kv()
	await expect(
		checkAppDbStorageAndAlert({ env: env(1_500_000_000, store), now }),
	).resolves.toEqual({
		status: 'below_threshold',
		totalBytes: 1_500_000_000,
		level: null,
	})
	expect(dispatch).not.toHaveBeenCalled()

	await expect(
		checkAppDbStorageAndAlert({ env: env(2_100_000_000, store), now }),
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
		checkAppDbStorageAndAlert({ env: env(2_100_000_000, store), now }),
	).resolves.toMatchObject({ status: 'cooldown', level: '2gb' })
	expect(dispatch).toHaveBeenCalledTimes(1)

	await expect(
		checkAppDbStorageAndAlert({ env: env(4_050_000_000, store), now }),
	).resolves.toMatchObject({ status: 'notified', level: '4gb' })
	expect(dispatch).toHaveBeenCalledTimes(2)
})

test('the lane skips when D1 reports no size and never writes APP_DB', async () => {
	const store = kv()
	await expect(
		checkAppDbStorageAndAlert({ env: env(null, store), now }),
	).resolves.toEqual({ status: 'skipped', reason: 'size_unavailable' })
	expect(store.put).not.toHaveBeenCalled()
	expect(dispatch).not.toHaveBeenCalled()
})

test('below the threshold or in the cooldown the lane reads only the size, never the tables', async () => {
	const store = kv()
	const queries: Array<string> = []
	await expect(
		checkAppDbStorageAndAlert({ env: env(1_500_000_000, store, queries), now }),
	).resolves.toMatchObject({ status: 'below_threshold' })
	expect(queries).toEqual(['SELECT 1 AS ok'])

	await checkAppDbStorageAndAlert({ env: env(2_100_000_000, store), now })
	queries.length = 0
	await expect(
		checkAppDbStorageAndAlert({ env: env(2_100_000_000, store, queries), now }),
	).resolves.toMatchObject({ status: 'cooldown' })
	expect(queries).toEqual(['SELECT 1 AS ok'])
})
