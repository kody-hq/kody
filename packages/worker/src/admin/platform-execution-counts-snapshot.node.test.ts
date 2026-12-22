import { beforeEach, expect, test, vi } from 'vitest'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { PlatformOrgExecutionCountsSlice } from '#worker/run-records/execution-counts.ts'
import {
	platformExecutionCountsMaxOrgsPerTick,
	platformExecutionCountsSnapshotKvKey,
	readPlatformExecutionCountsSnapshot,
	refreshPlatformExecutionCountsSnapshot,
	viewPlatformExecutionCountsSnapshot,
} from './platform-execution-counts-snapshot.ts'

const mocks = vi.hoisted(() => ({
	loadPlatformOrgExecutionCountsSlice: vi.fn(),
}))

vi.mock('#worker/run-records/service.ts', () => ({
	loadPlatformOrgExecutionCountsSlice:
		mocks.loadPlatformOrgExecutionCountsSlice,
}))

function fakeKv() {
	const store = new Map<string, string>()
	return {
		store,
		kv: {
			get: vi.fn(async (key: string, type?: string) => {
				const raw = store.get(key)
				if (raw == null) return null
				return type === 'json' ? JSON.parse(raw) : raw
			}),
			put: vi.fn(async (key: string, value: string) => {
				store.set(key, value)
			}),
		} as unknown as KVNamespace,
	}
}

function fakeDb(orgIds: Array<string>) {
	return {
		prepare: vi.fn(() => ({
			bind: vi.fn((limit: number) => ({
				all: vi.fn(async () => ({
					results: orgIds.slice(0, limit).map((id) => ({ id: id as OwnerId })),
				})),
			})),
		})),
	} as unknown as D1Database
}

beforeEach(() => {
	mocks.loadPlatformOrgExecutionCountsSlice.mockReset()
})

test('refreshPlatformExecutionCountsSnapshot aggregates across orgs into a content-free KV snapshot', async () => {
	const { kv, store } = fakeKv()
	const slicesByOrg: Record<string, PlatformOrgExecutionCountsSlice> = {
		'org-a': {
			lifetime: [
				{
					surface: 'execute',
					locationKind: 'cloud',
					status: 'success',
					count: 10,
					totalDurationMs: 1_000,
				},
				{
					surface: 'execute',
					locationKind: 'context',
					status: 'success',
					count: 4,
					totalDurationMs: 800,
				},
			],
			daily: [
				{
					day: '2026-09-10',
					surface: 'execute',
					locationKind: 'cloud',
					status: 'success',
					count: 3,
					totalDurationMs: 300,
				},
			],
			monthly: [
				{
					month: '2026-09',
					surface: 'execute',
					locationKind: 'cloud',
					status: 'success',
					count: 10,
					totalDurationMs: 1_000,
				},
			],
		},
		'org-b': {
			lifetime: [
				{
					surface: 'execute',
					locationKind: 'local',
					status: 'error',
					count: 2,
					totalDurationMs: 500,
				},
				{
					surface: 'job',
					locationKind: 'cloud',
					status: 'success',
					count: 5,
					totalDurationMs: 2_500,
				},
			],
			daily: [
				{
					day: '2026-09-10',
					surface: 'execute',
					locationKind: 'local',
					status: 'error',
					count: 2,
					totalDurationMs: 500,
				},
			],
			monthly: [
				{
					month: '2026-09',
					surface: 'job',
					locationKind: 'cloud',
					status: 'success',
					count: 5,
					totalDurationMs: 2_500,
				},
			],
		},
	}

	mocks.loadPlatformOrgExecutionCountsSlice.mockImplementation(
		async ({ userId }: { userId: string }) => slicesByOrg[userId] ?? null,
	)

	const snapshot = await refreshPlatformExecutionCountsSnapshot({
		env: {
			APP_DB: fakeDb(['org-a', 'org-b']),
			BUNDLE_ARTIFACTS_KV: kv,
		} as unknown as Env,
		now: new Date('2026-09-11T00:00:00.000Z'),
	})

	expect(snapshot.completeness).toEqual({
		orgsAttempted: 2,
		orgsLoaded: 2,
		complete: true,
		snapshotUpdatedAt: '2026-09-11T00:00:00.000Z',
	})
	expect(snapshot.lifetime.total).toBe(21)
	expect(snapshot.lifetime.success).toBe(19)
	expect(snapshot.lifetime.error).toBe(2)
	expect(snapshot.lifetime.totalDurationMs).toBe(4_800)
	expect(snapshot.lifetime.byLocationKind.cloud.total).toBe(15)
	expect(snapshot.lifetime.byLocationKind.context.total).toBe(4)
	expect(snapshot.lifetime.byLocationKind.local.total).toBe(2)

	// Content-free check: no org IDs appear in the persisted KV snapshot
	const raw = store.get(platformExecutionCountsSnapshotKvKey) ?? ''
	expect(raw).not.toContain('org-a')
	expect(raw).not.toContain('org-b')

	const readBack = await readPlatformExecutionCountsSnapshot(kv)
	expect(readBack).toEqual(snapshot)

	const dayView = viewPlatformExecutionCountsSnapshot(snapshot, {
		granularity: 'day',
		since: '2026-09-10',
		until: '2026-09-10',
	})
	expect(dayView.window.totals.total).toBe(5)
	expect(dayView.window.buckets).toHaveLength(1)

	const monthBoundDayView = viewPlatformExecutionCountsSnapshot(snapshot, {
		granularity: 'day',
		since: '2026-09',
		until: '2026-09',
	})
	expect(monthBoundDayView.window.totals.total).toBe(5)
	expect(monthBoundDayView.window.buckets).toHaveLength(1)

	const monthView = viewPlatformExecutionCountsSnapshot(snapshot, {
		granularity: 'month',
		since: '2026-09',
		until: '2026-09',
	})
	expect(monthView.window.totals.total).toBe(15)
})

test('refreshPlatformExecutionCountsSnapshot caps per-tick fanout and marks incomplete', async () => {
	const { kv } = fakeKv()
	const orgIds = Array.from(
		{ length: platformExecutionCountsMaxOrgsPerTick + 5 },
		(_, i) => `org-${i}`,
	)
	mocks.loadPlatformOrgExecutionCountsSlice.mockResolvedValue({
		lifetime: [],
		daily: [],
		monthly: [],
	})

	const snapshot = await refreshPlatformExecutionCountsSnapshot({
		env: {
			APP_DB: fakeDb(orgIds),
			BUNDLE_ARTIFACTS_KV: kv,
		} as unknown as Env,
		now: new Date('2026-09-11T00:00:00.000Z'),
	})

	expect(snapshot.completeness.orgsAttempted).toBe(
		platformExecutionCountsMaxOrgsPerTick,
	)
	expect(snapshot.completeness.complete).toBe(false)
})

test('readPlatformExecutionCountsSnapshot returns null when KV is empty', async () => {
	const { kv } = fakeKv()
	expect(await readPlatformExecutionCountsSnapshot(kv)).toBeNull()
	expect(await readPlatformExecutionCountsSnapshot(undefined)).toBeNull()
})
