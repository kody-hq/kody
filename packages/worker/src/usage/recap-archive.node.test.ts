import { expect, test, vi } from 'vitest'
import {
	createMigratedDb,
	insertTestUser,
} from '#worker/test-support/account-export.ts'
import {
	archiveRecapDays,
	buildRecapArchiveObjects,
	deleteRecapArchiveForSubject,
	isRecapArchiveYearPrunable,
	pruneRecapArchive,
	recapArchiveCandidateDays,
	type RecapArchiveBucket,
} from './recap-archive.ts'
import type { RecapActivityRow } from './recap-rollups-build.ts'
import { queryRecapActivity } from './recap-rollups.ts'
import type * as recapRollups from './recap-rollups.ts'

vi.mock('./recap-rollups.ts', async (importOriginal) => ({
	...(await importOriginal<typeof recapRollups>()),
	queryRecapActivity: vi.fn(),
}))

function memoryBucket(initial: Array<string> = []) {
	const objects = new Map<string, string>(initial.map((key) => [key, '']))
	const bucket = {
		async get(key: string) {
			const body = objects.get(key)
			return body == null
				? null
				: ({ json: async () => JSON.parse(body || '{}') } as R2ObjectBody)
		},
		async put(key: string, value: string) {
			objects.set(key, String(value))
			return {} as R2Object
		},
		async delete(keys: string | Array<string>) {
			for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key)
		},
		async list(options?: R2ListOptions) {
			const keys = [...objects.keys()]
				.filter((key) => key.startsWith(options?.prefix ?? ''))
				.sort()
			const start = options?.cursor ? Number(options.cursor) : 0
			const limit = options?.limit ?? 1000
			const page = keys.slice(start, start + limit)
			const truncated = start + limit < keys.length
			return {
				objects: page.map((key) => ({ key })),
				truncated,
				cursor: truncated ? String(start + limit) : undefined,
				delimitedPrefixes: [],
			} as unknown as R2Objects
		},
	} satisfies RecapArchiveBucket
	return { bucket: bucket as unknown as RecapArchiveBucket, objects }
}

const rows: Array<RecapActivityRow> = [
	{
		orgId: 'org-1',
		actorUserId: 'person-1',
		eventType: 'search',
		hour: '2026-12-02T09',
		packageId: '',
		entityId: '',
		count: 2,
	},
	{
		orgId: 'org-1',
		actorUserId: '',
		eventType: 'job_run',
		hour: '2026-12-02T10',
		packageId: 'pkg-1',
		entityId: '',
		count: 1,
	},
	{
		orgId: 'org-1',
		actorUserId: 'person-1',
		eventType: 'execute',
		hour: '2026-12-03T10',
		packageId: '',
		entityId: '',
		count: 9,
	},
]

test('archive objects are per subject per day and hold only ids and counts', () => {
	const objects = buildRecapArchiveObjects('2026-12-02', rows)
	expect(objects.map((object) => object.key)).toEqual([
		'recap-raw/v1/2026/org/org-1/2026-12-02.ndjson',
		'recap-raw/v1/2026/user/person-1/2026-12-02.ndjson',
	])
	const org = objects[0]!.lines.map((line) => JSON.parse(line))
	expect(org).toEqual([
		{ h: '09', t: 'search', i: 1, n: 2 },
		{ h: '10', t: 'job_run', i: 0, p: 'pkg-1', n: 1 },
	])
	const person = objects[1]!.lines.map((line) => JSON.parse(line))
	expect(person).toEqual([{ h: '09', t: 'search', o: 'org-1', n: 2 }])
	for (const line of [...org, ...person]) {
		for (const key of Object.keys(line)) {
			expect(['h', 't', 'i', 'o', 'p', 'e', 'n']).toContain(key)
		}
	}
})

test('a raw year is kept through the year and pruned from March 1 next year', () => {
	expect(
		isRecapArchiveYearPrunable(2026, new Date('2026-12-31T23:00:00Z')),
	).toBe(false)
	expect(
		isRecapArchiveYearPrunable(2026, new Date('2027-02-28T23:59:59Z')),
	).toBe(false)
	expect(
		isRecapArchiveYearPrunable(2026, new Date('2027-03-01T00:00:00Z')),
	).toBe(true)
	const days = recapArchiveCandidateDays(new Date('2027-01-05T00:40:00Z'))
	expect(days[0]).toBe('2026-10-12')
	expect(days.at(-1)).toBe('2027-01-04')
	expect(recapArchiveCandidateDays(new Date('2027-04-02T00:40:00Z'))[0]).toBe(
		'2027-01-07',
	)
})

test('prune drops only finished years and resumes across runs', async () => {
	const { bucket, objects } = memoryBucket([
		'recap-raw/v1/2026/org/org-1/2026-12-01.ndjson',
		'recap-raw/v1/2026/user/person-1/2026-12-01.ndjson',
		'recap-raw/v1/2026/user/person-1/2026-12-02.ndjson',
		'recap-state/v2/archive/2026/2026-12-01.json',
		'recap-raw/v1/2027/org/org-1/2027-01-01.ndjson',
	])
	const early = await pruneRecapArchive({
		bucket,
		now: new Date('2027-02-28T23:40:00Z'),
	})
	expect(early).toEqual({ prunedYears: [], deletedObjects: 0 })
	const partial = await pruneRecapArchive({
		bucket,
		now: new Date('2027-03-01T00:40:00Z'),
		maxDeletes: 2,
	})
	expect(partial).toEqual({ prunedYears: [], deletedObjects: 2 })
	const rest = await pruneRecapArchive({
		bucket,
		now: new Date('2027-03-01T01:40:00Z'),
	})
	expect(rest).toEqual({ prunedYears: [2026], deletedObjects: 2 })
	expect([...objects.keys()]).toEqual([
		'recap-raw/v1/2027/org/org-1/2027-01-01.ndjson',
	])
})

test('prune clears retired first-deploy state so days re-archive', async () => {
	const { bucket, objects } = memoryBucket([
		'recap-state/v1/backfill/2026-09.json',
		'recap-state/v1/archive/2026/2026-11-30.json',
		'recap-state/v2/archive/2026/2026-11-30.json',
		'recap-raw/v1/2026/org/org-1/2026-11-30.ndjson',
	])
	const result = await pruneRecapArchive({
		bucket,
		now: new Date('2026-12-02T08:40:00Z'),
	})
	expect(result).toEqual({ prunedYears: [], deletedObjects: 2 })
	expect([...objects.keys()]).toEqual([
		'recap-state/v2/archive/2026/2026-11-30.json',
		'recap-raw/v1/2026/org/org-1/2026-11-30.ndjson',
	])
})

test('account deletion removes every person and org object for the id only', async () => {
	const { bucket, objects } = memoryBucket([
		'recap-raw/v1/2026/user/person-1/2026-12-01.ndjson',
		'recap-raw/v1/2026/org/person-1/2026-12-01.ndjson',
		'recap-raw/v1/2027/user/person-1/2027-01-01.ndjson',
		'recap-raw/v1/2026/user/person-10/2026-12-01.ndjson',
		'recap-raw/v1/2026/org/org-1/2026-12-01.ndjson',
	])
	const deleted = await deleteRecapArchiveForSubject({
		bucket,
		subjectId: 'person-1',
		now: new Date('2027-02-01T00:00:00Z'),
	})
	expect(deleted).toBe(3)
	expect([...objects.keys()].sort()).toEqual([
		'recap-raw/v1/2026/org/org-1/2026-12-01.ndjson',
		'recap-raw/v1/2026/user/person-10/2026-12-01.ndjson',
	])
	expect(
		await deleteRecapArchiveForSubject({ bucket, subjectId: '../x' }),
	).toBe(0)
})

function seedArchiveSubjects() {
	const migrated = createMigratedDb()
	insertTestUser(migrated.sqlite, {
		id: 1,
		username: 'user-a',
		stableUserId: 'person-1',
	})
	migrated.sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			VALUES ('org-1', 'org-one', 'free', '2026-01-01', '2026-01-01')`,
		)
		.run()
	vi.mocked(queryRecapActivity).mockImplementation(async (_env, window) =>
		window.start.startsWith('2026-01-01')
			? ['person-1', 'person-gone'].map((actorUserId) => ({
					orgId: 'org-1',
					actorUserId,
					eventType: 'search' as const,
					hour: '2026-01-01T09',
					packageId: '',
					entityId: '',
					count: 1,
				}))
			: [],
	)
	return migrated
}

const archiveNow = new Date('2026-01-03T00:40:00Z')
const orgKey = 'recap-raw/v1/2026/org/org-1/2026-01-01.ndjson'
const personKey = 'recap-raw/v1/2026/user/person-1/2026-01-01.ndjson'

test('archive retries a transient R2 PUT error and completes the day', async () => {
	const { db } = seedArchiveSubjects()
	const { bucket, objects } = memoryBucket()
	const put = vi
		.spyOn(bucket, 'put')
		.mockRejectedValueOnce(
			new Error(
				'put: We encountered an internal error. Please try again. (10001)',
			),
		)

	const result = await archiveRecapDays({
		env: { APP_DB: db },
		bucket,
		now: archiveNow,
	})

	expect(put.mock.calls[0]?.[0]).toBe(orgKey)
	expect(put.mock.calls[1]).toEqual(put.mock.calls[0])
	expect(result).toMatchObject({
		objectsWritten: 2,
		daysCompleted: ['2026-01-01', '2026-01-02'],
	})
	expect(objects.has(orgKey)).toBe(true)
})

test('archive skips deleted subjects and resumes by key when the subject list shrinks', async () => {
	const { sqlite, db } = seedArchiveSubjects()
	const { bucket, objects } = memoryBucket()
	const env = { APP_DB: db }
	const first = await archiveRecapDays({
		env,
		bucket,
		now: archiveNow,
		putBudget: 1,
	})
	expect(first).toMatchObject({ objectsWritten: 1, pendingDay: '2026-01-01' })
	expect(objects.has(orgKey)).toBe(true)
	sqlite
		.prepare(`UPDATE orgs SET deleted_at = '2026-01-03' WHERE id = 'org-1'`)
		.run()
	const second = await archiveRecapDays({ env, bucket, now: archiveNow })
	expect(second?.daysCompleted).toEqual(['2026-01-01', '2026-01-02'])
	expect(
		[...objects.keys()].filter((key) => key.startsWith('recap-raw/')),
	).toEqual([orgKey, personKey])
})

test('archive removes what it just wrote when the subject is deleted mid-run', async () => {
	const { sqlite, db } = seedArchiveSubjects()
	const { bucket, objects } = memoryBucket()
	const put = bucket.put.bind(bucket)
	bucket.put = (async (key: string, value: string) => {
		if (key === personKey) {
			sqlite
				.prepare(
					`UPDATE users SET deleting_at = '2026-01-03' WHERE stable_user_id = 'person-1'`,
				)
				.run()
		}
		return put(key, value)
	}) as RecapArchiveBucket['put']
	const result = await archiveRecapDays({
		env: { APP_DB: db },
		bucket,
		now: archiveNow,
	})
	expect(result?.objectsWritten).toBe(1)
	expect(
		[...objects.keys()].filter((key) => key.startsWith('recap-raw/')),
	).toEqual([orgKey])
})

test('archive still removes a deleted subject object when a later put fails', async () => {
	const { sqlite, db } = seedArchiveSubjects()
	const { bucket, objects } = memoryBucket()
	const put = bucket.put.bind(bucket)
	bucket.put = (async (key: string, value: string) => {
		if (key === personKey) throw new Error('r2 down')
		const written = await put(key, value)
		sqlite
			.prepare(`UPDATE orgs SET deleting_at = '2026-01-03' WHERE id = 'org-1'`)
			.run()
		return written
	}) as RecapArchiveBucket['put']
	await expect(
		archiveRecapDays({ env: { APP_DB: db }, bucket, now: archiveNow }),
	).rejects.toThrow('r2 down')
	expect(
		[...objects.keys()].filter((key) => key.startsWith('recap-raw/')),
	).toEqual([])
})
