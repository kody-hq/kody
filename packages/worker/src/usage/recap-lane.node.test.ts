import { expect, test, vi } from 'vitest'
import { createMigratedDb } from '#worker/test-support/account-export.ts'
import type { RecapArchiveBucket } from './recap-archive.ts'
import {
	recapBackfillCandidateMonths,
	recapLiveMonths,
	runRecapRollupsLane,
} from './recap-lane.ts'

function memoryBucket() {
	const objects = new Map<string, string>()
	const bucket = {
		async get(key: string) {
			const body = objects.get(key)
			return body == null
				? null
				: ({ json: async () => JSON.parse(body) } as unknown as R2ObjectBody)
		},
		async put(key: string, value: string) {
			objects.set(key, String(value))
			return {} as R2Object
		},
		async delete(keys: string | Array<string>) {
			for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key)
		},
		async list(options?: R2ListOptions) {
			return {
				objects: [...objects.keys()]
					.filter((key) => key.startsWith(options?.prefix ?? ''))
					.sort()
					.map((key) => ({ key })),
				truncated: false,
				delimitedPrefixes: [],
			} as unknown as R2Objects
		},
	}
	return { bucket: bucket as unknown as RecapArchiveBucket, objects }
}

test('live months include the previous month during the first week', () => {
	expect(recapLiveMonths(new Date('2026-12-03T00:40:00Z'))).toEqual([
		'2026-12',
		'2026-11',
	])
	expect(recapLiveMonths(new Date('2026-12-15T00:40:00Z'))).toEqual(['2026-12'])
	const backfill = recapBackfillCandidateMonths(
		new Date('2026-12-15T00:40:00Z'),
	)
	expect(backfill[0]).toBe('2026-11')
	expect(backfill).toHaveLength(24)
	expect(backfill.at(-1)).toBe('2024-12')
})

test('without Analytics Engine the lane skips recent months and still backfills older ones from usage_rollups', async () => {
	const { sqlite, db } = createMigratedDb()
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			VALUES ('org-team', 'team', 'free', '2024-01-01', '2024-01-01')`,
		)
		.run()
	const insert = sqlite.prepare(
		`INSERT INTO usage_rollups (user_id, metric, month, event_count) VALUES (?, ?, ?, ?)`,
	)
	insert.run('org-team', 'execute', '2025-01', 4)
	insert.run('org-team', 'execute', '2026-06', 9)
	const fetchMock = vi.fn()
	vi.stubGlobal('fetch', fetchMock)
	const { bucket, objects } = memoryBucket()
	const env = { APP_DB: db, RECAP_ARCHIVE: bucket }
	const now = new Date('2026-12-15T00:40:00Z')
	try {
		const first = await runRecapRollupsLane({ env, now })
		expect(first.errors).toEqual([])
		expect(first.rebuilt).toEqual([])
		expect(first.archive).toBeNull()
		// Recent months need Analytics Engine and stay unmarked for a retry;
		// older months still fill from usage_rollups.
		expect(first.backfilled.map((result) => result.month)).toEqual([
			'2026-09',
			'2026-08',
			'2026-07',
			'2026-06',
		])
	} finally {
		vi.unstubAllGlobals()
	}
	expect(fetchMock).not.toHaveBeenCalled()
	expect(
		[...objects.keys()].filter((key) =>
			key.startsWith('recap-state/v1/backfill/'),
		),
	).toEqual([
		'recap-state/v1/backfill/2026-09.json',
		'recap-state/v1/backfill/2026-08.json',
		'recap-state/v1/backfill/2026-07.json',
		'recap-state/v1/backfill/2026-06.json',
	])
	const rows = sqlite
		.prepare(`SELECT COUNT(*) AS n FROM recap_monthly_rollups`)
		.get() as { n: number }
	expect(rows.n).toBe(1)
})

test('the lane fills old months from usage_rollups in batches with resumable markers', async () => {
	const { sqlite, db } = createMigratedDb()
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			VALUES ('org-team', 'team', 'free', '2024-01-01', '2024-01-01')`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO usage_rollups (user_id, metric, month, event_count) VALUES ('org-team', 'execute', '2026-06', 9)`,
		)
		.run()
	vi.stubGlobal(
		'fetch',
		vi.fn(
			async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
		),
	)
	const { bucket, objects } = memoryBucket()
	const env = {
		APP_DB: db,
		RECAP_ARCHIVE: bucket,
		USAGE_EVENTS: { writeDataPoint() {} },
		CLOUDFLARE_ACCOUNT_ID: 'account-1',
		CLOUDFLARE_API_TOKEN: 'token-1',
	}
	const now = new Date('2026-12-15T00:40:00Z')
	const markers = () =>
		[...objects.keys()].filter((key) =>
			key.startsWith('recap-state/v1/backfill/'),
		)
	try {
		const runs = []
		for (let run = 0; run < 7; run++) {
			runs.push(await runRecapRollupsLane({ env, now }))
		}
		for (const result of runs) {
			expect(result.errors).toEqual([])
			expect(result.backfilled.length).toBeLessThanOrEqual(4)
		}
		expect(runs[0]!.backfilled.map((month) => month.month)).toEqual([
			'2026-11',
			'2026-10',
			'2026-09',
			'2026-08',
		])
		expect(markers()).toHaveLength(24)
		expect(runs.at(-1)!.backfilled).toEqual([])
	} finally {
		vi.unstubAllGlobals()
	}
	const june = sqlite
		.prepare(
			`SELECT subject_kind, source, executes, searches FROM recap_monthly_rollups WHERE month = '2026-06'`,
		)
		.all()
	expect(june).toEqual([
		{
			subject_kind: 'org',
			source: 'usage_rollups',
			executes: 9,
			searches: null,
		},
	])
})
