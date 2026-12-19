import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import {} from '@kody-internal/shared/backup-d1-paced.ts'
import {
	backupBlobKey,
	backupStagingSchemaVersion,
	sealedFullManifestKey,
	stagingArtifactsIndexKey,
	stagingMailboxDumpKey,
	stagingMailboxIndexKey,
	stagingR2IndexKey,
	stagingRunLogDumpKey,
	stagingRunLogIndexKey,
	stagingStorageDumpKey,
	stagingStorageIndexKey,
	stagingSummaryKey,
} from '@kody-internal/shared/backup-staging.ts'
import { test, vi } from 'vitest'

import {
	MemoryBucket,
	environment,
	putPacedSeal,
} from './backup-control-plane-test-support.ts'
import { BackupError } from './backup-policy.ts'
import type { BackupEnvironment } from './backup-types.ts'
import { createR2CallBudget } from './r2-call-budget.ts'
import {
	readFullManifest,
	sealBlobVerifyBatchSize,
	sealFullBackupDay,
	sealRecentCompleteDays,
	stagingSealBlobVerificationKey,
} from './seal-full-backup.ts'
import {
	captureFullSealBlocked,
	captureSealScanSubrequestLimit,
} from './sentry.ts'

vi.mock('./sentry.ts', () => ({
	captureFullSealBlocked: vi.fn(),
	captureSealScanSubrequestLimit: vi.fn(),
}))

function sha256Text(value: string): string {
	return createHash('sha256').update(value).digest('hex')
}

const dumpBodies = {
	storage: '{"key":"a","valueJson":"1"}\n',
	mailbox: '{"kind":"thread","row":{"id":"thread-1"}}\n',
	runLog:
		'{"kind":"activationMilestone","row":{"milestone":"package_activated"}}\n',
} as const
const sealedDumpKeys = (day: string) => ({
	storage: `daily/full/${day}/storage/${encodeURIComponent('user-storage-1')}.ndjson`,
	mailbox: `daily/full/${day}/mailbox/${encodeURIComponent('user-owner-1')}.ndjson`,
	runLog: `daily/full/${day}/run-log/${encodeURIComponent('user-owner-1')}.ndjson`,
})
const jobsSource = {
	id: '44444444-4444-4444-8444-444444444444',
	name: 'kody-jobs',
}

const auditSource = {
	id: '55555555-5555-4555-8555-555555555555',
	name: 'kody-audit',
}

/** Production shape: APP + AUDIT + JOBS paced. */
function usePacedOnlySources(env: BackupEnvironment) {
	const app = { id: env.SOURCE_DATABASE_ID, name: env.SOURCE_DATABASE_NAME }
	env.SOURCE_DATABASES = JSON.stringify([app, jobsSource])
	env.D1_PACED_SOURCES = JSON.stringify([app, auditSource, jobsSource])
	env.ALLOWED_SOURCE_DATABASE_IDS = `${app.id},${jobsSource.id}`
	return [app, auditSource, jobsSource]
}

async function putBody(bucket: MemoryBucket, objectKey: string, body: string) {
	await bucket.put(objectKey, body)
	return { objectKey, bytes: body.length, sha256: sha256Text(body) }
}

async function seedCompleteDay(
	bucket: MemoryBucket,
	day = '2026-07-22',
	options: {
		duplicateIndexEntry?: boolean
		blobCount?: number
		additionalStorageDumps?: number
	} = {},
) {
	const env = environment(bucket)
	await putPacedSeal(
		bucket,
		{ id: env.SOURCE_DATABASE_ID, name: env.SOURCE_DATABASE_NAME },
		day,
	)
	const ownerId = ownerIdFromStored('user-owner-1')
	const index = (entries: Array<unknown>) =>
		JSON.stringify({ schemaVersion: backupStagingSchemaVersion, day, entries })
	const storageEntry = {
		storageId: 'user-storage-1',
		entryCount: 1,
		...(await putBody(
			bucket,
			stagingStorageDumpKey(day, 'user-storage-1'),
			dumpBodies.storage,
		)),
	}
	const storageEntries = [storageEntry]
	for (let i = 0; i < (options.additionalStorageDumps ?? 0); i += 1) {
		const storageId = `storage-${i}`
		storageEntries.push({
			storageId,
			entryCount: 1,
			...(await putBody(
				bucket,
				stagingStorageDumpKey(day, storageId),
				dumpBodies.storage,
			)),
		})
	}
	if (options.duplicateIndexEntry) storageEntries.push(storageEntry)
	const mailboxEntry = {
		ownerId,
		entryCount: 1,
		...(await putBody(
			bucket,
			stagingMailboxDumpKey(day, ownerId),
			dumpBodies.mailbox,
		)),
	}
	const runLogEntry = {
		ownerId,
		entryCount: 1,
		...(await putBody(
			bucket,
			stagingRunLogDumpKey(day, ownerId),
			dumpBodies.runLog,
		)),
	}
	const blobHashes = Array.from({ length: options.blobCount ?? 1 }, (_, i) =>
		i.toString(16).padStart(64, 'e'),
	)
	for (const blobHash of blobHashes) {
		await bucket.put(backupBlobKey(blobHash), 'x')
	}
	const summary = {
		schemaVersion: backupStagingSchemaVersion,
		day,
		startedAt: `${day}T03:00:00.000Z`,
		completedAt: `${day}T03:05:00.000Z`,
		buildCommit: 'abc123',
		mailboxIndex: await putBody(
			bucket,
			stagingMailboxIndexKey(day),
			index([mailboxEntry]),
		),
		runLogIndex: await putBody(
			bucket,
			stagingRunLogIndexKey(day),
			index([runLogEntry]),
		),
		storageIndex: await putBody(
			bucket,
			stagingStorageIndexKey(day),
			index(storageEntries),
		),
		r2Indexes: {
			'email-blobs': await putBody(
				bucket,
				stagingR2IndexKey(day, 'email-blobs'),
				blobHashes
					.map(
						(blobHash, i) =>
							`{"key":"blob-${i}","size":1,"sha256":"${blobHash}"}\n`,
					)
					.join(''),
			),
		},
		artifactsIndex: await putBody(
			bucket,
			stagingArtifactsIndexKey(day),
			index([]),
		),
		blobsWritten: blobHashes.length,
		blobsReused: 0,
		warnings: [],
	}
	await bucket.put(stagingSummaryKey(day), JSON.stringify(summary))
	return {
		env,
		day,
		seal: (time = '04:00') =>
			sealFullBackupDay(env, day, new Date(`${day}T${time}:00.000Z`)),
		sealedManifest: () =>
			readFullManifest(
				bucket as unknown as R2Bucket,
				sealedFullManifestKey(day),
			),
	}
}

function addJobsSource(env: BackupEnvironment) {
	env.SOURCE_DATABASES = JSON.stringify([
		{ id: env.SOURCE_DATABASE_ID, name: env.SOURCE_DATABASE_NAME },
		jobsSource,
	])
	env.ALLOWED_SOURCE_DATABASE_IDS = `${env.SOURCE_DATABASE_ID},${jobsSource.id}`
}

const alreadySealed = (day: string) => ({
	kind: 'sealed',
	day,
	manifestKey: sealedFullManifestKey(day),
	alreadySealed: true,
})

test('sealFullBackupDay seals a complete day, is idempotent, short-circuits sealed days, and adopts a concurrent winner', async () => {
	const bucket = new MemoryBucket()
	const seeded = await seedCompleteDay(bucket)
	const { env, day } = seeded
	const first = await seeded.seal()
	assert.equal(first.kind, 'sealed')
	if (first.kind !== 'sealed') return
	assert.equal(first.alreadySealed, false)
	const sealed = await seeded.sealedManifest()
	assert.ok(sealed)
	assert.equal(sealed?.payload.day, day)
	assert.equal(
		sealed?.payload.schemaVersion === 3
			? sealed.payload.mailboxIndex.objectKey
			: null,
		`daily/full/${day}/mailbox-index.json`,
	)
	assert.ok(await bucket.head(sealedDumpKeys(day).mailbox))
	assert.equal(sealed?.payload.d1Sources, undefined)
	assert.deepEqual(
		sealed?.payload.schemaVersion === 3
			? sealed.payload.d1Paced.map((source) => source.databaseId)
			: null,
		[env.SOURCE_DATABASE_ID],
	)

	assert.deepEqual(await seeded.seal('04:01'), alreadySealed(day))

	const manifestKey = sealedFullManifestKey(day)
	const winnerText = await (await bucket.get(manifestKey))!.text()
	await bucket.delete(manifestKey)
	bucket.raceOnNextPut(manifestKey, winnerText)
	const raced = await seeded.seal('04:05')
	assert.equal(raced.kind, 'sealed')
	if (raced.kind !== 'sealed') return
	assert.equal(raced.alreadySealed, true)
	assert.equal(await (await bucket.get(manifestKey))?.text(), winnerText)

	// Already-sealed days short-circuit before a newly configured source
	// (with no manifest yet) is checked.
	addJobsSource(env)
	assert.deepEqual(await seeded.seal('04:10'), alreadySealed(day))
})

test('a REST-era manifest fails the seal instead of passing as sealed', async () => {
	vi.spyOn(console, 'log').mockImplementation(() => undefined)
	const bucket = new MemoryBucket()
	const seeded = await seedCompleteDay(bucket)
	await seeded.seal()
	const manifestKey = sealedFullManifestKey(seeded.day)
	const stored = JSON.parse(await (await bucket.get(manifestKey))!.text()) as {
		schemaVersion: number
		payload: { schemaVersion: number }
	}
	stored.schemaVersion = 2
	stored.payload.schemaVersion = 2
	const restEraBody = JSON.stringify(stored)
	await bucket.put(manifestKey, restEraBody)

	await assert.rejects(seeded.seal('04:01'), { code: 'full-manifest-rest-era' })
	assert.equal(await (await bucket.get(manifestKey))?.text(), restEraBody)
})

test('sealFullBackupDay completes over locked partial state and duplicate index entries', async () => {
	// Reproduces the 2026-07-28 production wedge: the bucket-lock rule
	// rejects puts on existing keys with error 10069, the storage index
	// contained duplicate entries from mid-window inventory drift, and a
	// partial earlier attempt had already copied some sealed objects. The
	// seal must fall through to byte comparison in all three situations.
	const bucket = new MemoryBucket()
	bucket.enableLockPolicy()
	const seeded = await seedCompleteDay(bucket, '2026-07-22', {
		duplicateIndexEntry: true,
	})
	await bucket.put(sealedDumpKeys(seeded.day).storage, dumpBodies.storage)

	const result = await seeded.seal()
	assert.equal(result.kind, 'sealed')
	if (result.kind !== 'sealed') return
	assert.equal(result.alreadySealed, false)
	assert.equal((await seeded.sealedManifest())?.payload.day, seeded.day)
})

test('sealFullBackupDay resumes a locked partial day without re-getting dump bodies', async () => {
	// 2026-09-04 production wedge: hourly seal copied every daily/full
	// object then timed out before writing the signed manifest. Resume must
	// HEAD sealed keys and skip staging re-download + 10069 byte-compare for
	// dumps whose sealed size already matches the staging index entry.
	const bucket = new MemoryBucket()
	bucket.enableLockPolicy()
	const day = '2026-09-04'
	const seeded = await seedCompleteDay(bucket, day)

	const sealedKeys = sealedDumpKeys(day)
	await bucket.put(sealedKeys.storage, dumpBodies.storage)
	await bucket.put(sealedKeys.mailbox, dumpBodies.mailbox)
	await bucket.put(sealedKeys.runLog, dumpBodies.runLog)
	const putsBeforeSeal = bucket.puts.length

	const stagingDumpKeys = new Set([
		stagingStorageDumpKey(day, 'user-storage-1'),
		stagingMailboxDumpKey(day, 'user-owner-1'),
		stagingRunLogDumpKey(day, 'user-owner-1'),
	])
	const getKeys: Array<string> = []
	const originalGet = bucket.get.bind(bucket)
	bucket.get = async (key: string) => {
		getKeys.push(key)
		return originalGet(key)
	}

	const result = await seeded.seal('20:00')
	assert.equal(result.kind, 'sealed')
	if (result.kind !== 'sealed') return
	assert.equal(result.alreadySealed, false)
	assert.ok(await bucket.head(sealedFullManifestKey(day)))
	// Resume must not re-get dump bodies already sealed with matching size,
	// must skip the putImmutableBytes body compare, and must not re-put
	// already-sealed dumps under the lock policy.
	assert.deepEqual(
		getKeys.filter((key) => stagingDumpKeys.has(key)),
		[],
	)
	const sealedDumpKeySet = new Set<string>(Object.values(sealedKeys))
	assert.deepEqual(
		getKeys.filter((key) => sealedDumpKeySet.has(key)),
		[],
	)
	assert.deepEqual(
		bucket.puts
			.slice(putsBeforeSeal)
			.filter((entry) => sealedDumpKeySet.has(entry.key)),
		[],
	)
})

test('a partial seal checks existing storage dumps in bounded waves', async () => {
	const bucket = new MemoryBucket()
	bucket.enableLockPolicy()
	const seeded = await seedCompleteDay(bucket, '2026-07-22', {
		additionalStorageDumps: 64,
	})
	const storagePrefix = `daily/full/${seeded.day}/storage/`
	const alreadyCopied = Array.from(
		{ length: 64 },
		(_, i) => `${storagePrefix}storage-${i}.ndjson`,
	)
	for (const key of alreadyCopied) await bucket.put(key, dumpBodies.storage)
	const putsBeforeSeal = bucket.puts.length
	const originalHead = bucket.head.bind(bucket)
	let active = 0
	let peak = 0
	bucket.head = async (key) => {
		if (!key.startsWith(storagePrefix)) return originalHead(key)
		active += 1
		peak = Math.max(peak, active)
		try {
			return await originalHead(key)
		} finally {
			active -= 1
		}
	}

	assert.equal((await seeded.seal()).kind, 'sealed')
	assert.equal(peak, 32)
	assert.deepEqual(
		bucket.puts
			.slice(putsBeforeSeal)
			.map(({ key }) => key)
			.filter((key) => key.startsWith(storagePrefix)),
		[sealedDumpKeys(seeded.day).storage],
	)
	assert.equal((await seeded.sealedManifest())?.payload.day, seeded.day)
})

test('sealFullBackupDay fails closed on staging storage or mailbox sha mismatches', async () => {
	for (const [tamperKey, body] of [
		[stagingStorageIndexKey, '{"tampered":true}'],
		[
			(day: string) => stagingMailboxDumpKey(day, 'user-owner-1'),
			'{"tampered":true}\n',
		],
	] as const) {
		const bucket = new MemoryBucket()
		const seeded = await seedCompleteDay(bucket)
		await bucket.put(tamperKey(seeded.day), body)
		await assert.rejects(
			seeded.seal(),
			(error: unknown) =>
				error instanceof BackupError && error.code === 'staging-sha-mismatch',
		)
		assert.equal(await bucket.head(sealedFullManifestKey(seeded.day)), null)
	}
})

test('sealFullBackupDay is incomplete when the 501st referenced blob is missing', async () => {
	const consoleError = vi.spyOn(console, 'error')
	consoleError.mockImplementation(() => undefined)
	const bucket = new MemoryBucket()
	const seeded = await seedCompleteDay(bucket)
	const lines: Array<string> = []
	for (let index = 0; index < 501; index += 1) {
		const hash = index.toString(16).padStart(64, '0')
		lines.push(
			JSON.stringify({ key: `blob-${String(index)}`, size: 1, sha256: hash }),
		)
		// Intentionally omit blob 500 so verification past the old sample cap fails.
		if (index < 500) await bucket.put(backupBlobKey(hash), 'x')
	}
	const summaryKey = stagingSummaryKey(seeded.day)
	const summary = (await (await bucket.get(summaryKey))!.json()) as {
		r2Indexes: Record<string, unknown>
	}
	summary.r2Indexes['email-blobs'] = await putBody(
		bucket,
		stagingR2IndexKey(seeded.day, 'email-blobs'),
		`${lines.join('\n')}\n`,
	)
	await bucket.put(summaryKey, JSON.stringify(summary))
	assert.deepEqual(await seeded.seal(), {
		kind: 'incomplete',
		day: seeded.day,
		reason: 'blob-missing',
	})
	assert.equal(await bucket.head(sealedFullManifestKey(seeded.day)), null)
})

test('the full seal seals from the paced lane alone', async () => {
	vi.spyOn(console, 'log').mockImplementation(() => undefined)
	const bucket = new MemoryBucket()
	const seeded = await seedCompleteDay(bucket, '2026-11-17')
	const sources = usePacedOnlySources(seeded.env)
	const seals: Array<{ manifestKey: string; manifestSha256: string }> = []
	for (const source of sources) {
		seals.push(await putPacedSeal(bucket, source, seeded.day))
	}

	const result = await seeded.seal()
	assert.equal(result.kind, 'sealed')
	const payload = (await seeded.sealedManifest())?.payload
	assert.equal(payload?.schemaVersion, 3)
	assert.deepEqual(
		payload?.schemaVersion === 3 ? payload.d1Paced : null,
		sources.map((source, index) => ({
			databaseId: source.id,
			databaseName: source.name,
			...seals[index],
		})),
	)
	assert.equal(payload?.d1ManifestKey, undefined)
	assert.equal(payload?.d1Sources, undefined)
})

test('a missing paced seal blocks the full seal and opens one Sentry issue per source', async () => {
	vi.spyOn(console, 'log').mockImplementation(() => undefined)
	vi.spyOn(console, 'error').mockImplementation(() => undefined)
	const bucket = new MemoryBucket()
	const seeded = await seedCompleteDay(bucket, '2026-11-17')
	usePacedOnlySources(seeded.env)
	await putPacedSeal(bucket, jobsSource, seeded.day)

	assert.deepEqual(await seeded.seal(), {
		kind: 'incomplete',
		day: seeded.day,
		reason: 'paced-d1-seal-missing',
		source: 'kody-audit',
	})
	assert.equal(await bucket.head(sealedFullManifestKey(seeded.day)), null)

	await sealRecentCompleteDays(
		seeded.env,
		new Date('2026-11-18T11:45:00.000Z'),
		2,
	)
	assert.deepEqual(vi.mocked(captureFullSealBlocked).mock.calls, [
		[
			{
				day: seeded.day,
				reason: 'paced-d1-seal-missing',
				source: 'kody-audit',
			},
		],
	])
})

test('a persistent R2 put failure on one day stays isolated and is logged with its cause', async () => {
	const consoleError = vi.spyOn(console, 'error')
	consoleError.mockImplementation(() => undefined)
	vi.spyOn(console, 'log').mockImplementation(() => undefined)
	const bucket = new MemoryBucket()
	const failing = await seedCompleteDay(bucket, '2026-07-22')
	const healthy = await seedCompleteDay(bucket, '2026-07-21')
	const put = bucket.put.bind(bucket)
	bucket.put = async (key, value, options) => {
		if (key.startsWith('daily/full/2026-07-22/')) {
			throw new Error(
				'put: We encountered an internal error. Please try again. (10001)',
			)
		}
		return put(key, value, options)
	}
	vi.useFakeTimers({ toFake: ['setTimeout'] })
	const scan = sealRecentCompleteDays(
		failing.env,
		new Date('2026-07-22T13:00:00.000Z'),
		2,
	)
	const rejected = assert.rejects(
		scan,
		(error: unknown) =>
			error instanceof BackupError && error.code === 'r2-platform-error',
	)
	let settled = false
	void rejected.finally(() => (settled = true))
	// Signing and hashing do real async work between retry waits.
	const realDeadline = performance.now() + 10_000
	while (!settled && performance.now() < realDeadline) {
		await vi.advanceTimersByTimeAsync(100)
		await new Promise((resolve) => setImmediate(resolve))
	}
	await rejected
	vi.useRealTimers()
	const failures = consoleError.mock.calls
		.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
		.filter((record) => record.event === 'full-backup-seal-failure')
	assert.deepEqual(failures, [
		{
			event: 'full-backup-seal-failure',
			status: 'failure',
			day: failing.day,
			errorCode: 'r2-platform-error',
		},
	])
	assert.equal((await healthy.sealedManifest())?.payload.day, healthy.day)
	vi.restoreAllMocks()
})

function scanLogs(spy: { mock: { calls: Array<Array<unknown>> } }) {
	return spy.mock.calls
		.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
		.filter((record) => record.event === 'full-backup-seal-scan-stopped')
}

test('a scan yields at ten minutes and the next quarter hour resumes from immutable copies', async () => {
	const consoleLog = vi
		.spyOn(console, 'log')
		.mockImplementation(() => undefined)
	const bucket = new MemoryBucket()
	bucket.enableLockPolicy()
	const day = '2026-07-22'
	const seeded = await seedCompleteDay(bucket, day)
	const keys = sealedDumpKeys(day)
	const today = await seedCompleteDay(bucket, '2026-07-23', { blobCount: 0 })
	assert.equal((await today.seal()).kind, 'sealed')
	const put = bucket.put.bind(bucket)
	let elapsed = 0
	const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
	bucket.put = async (key, value, options) => {
		const result = await put(key, value, options)
		if (key === keys.storage) elapsed = 600_000
		return result
	}
	const get = vi.spyOn(bucket, 'get')
	const alert = vi.mocked(captureFullSealBlocked)
	alert.mockClear()

	try {
		await sealRecentCompleteDays(
			seeded.env,
			new Date('2026-07-23T08:30:00Z'),
			2,
		)
		assert.equal(await seeded.sealedManifest(), null)
		assert.ok(await bucket.head(keys.storage))
		assert.equal(await bucket.head(keys.mailbox), null)
		assert.deepEqual(scanLogs(consoleLog), [
			{
				event: 'full-backup-seal-scan-stopped',
				status: 'success',
				day,
				errorCode: 'seal-scan-wall-budget-exhausted',
				r2Calls: scanLogs(consoleLog)[0]?.r2Calls,
				elapsedMs: 600_000,
			},
		])
		assert.deepEqual(alert.mock.calls, [
			[{ day, reason: 'seal-scan-wall-budget-exhausted' }],
		])
		get.mockClear()
		await sealRecentCompleteDays(seeded.env, new Date(`${day}T08:45:00Z`), 1)
		assert.equal((await seeded.sealedManifest())?.payload.day, day)
		assert.ok(
			!get.mock.calls.some(
				([key]) => key === stagingStorageDumpKey(day, 'user-storage-1'),
			),
		)
		assert.equal(
			bucket.puts.filter(({ key }) => key === keys.storage).length,
			1,
		)
	} finally {
		alert.mockClear()
		clock.mockRestore()
		get.mockRestore()
		consoleLog.mockRestore()
	}
})

test('wall-budget yield does not flag yesterday when its manifest was not inspected', async () => {
	const consoleLog = vi
		.spyOn(console, 'log')
		.mockImplementation(() => undefined)
	const alert = vi.mocked(captureFullSealBlocked)
	alert.mockClear()
	const bucket = new MemoryBucket()
	const yesterday = await seedCompleteDay(bucket, '2026-07-21')
	assert.equal((await yesterday.seal()).kind, 'sealed')
	const today = await seedCompleteDay(bucket, '2026-07-22')
	const put = bucket.put.bind(bucket)
	let elapsed = 0
	const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
	const get = vi.spyOn(bucket, 'get')
	bucket.put = async (key, value, options) => {
		const result = await put(key, value, options)
		if (key === sealedFullManifestKey(today.day)) elapsed = 600_000
		return result
	}

	try {
		await sealRecentCompleteDays(today.env, new Date('2026-07-22T08:45:00Z'), 2)
		assert.equal(scanLogs(consoleLog)[0]?.day, yesterday.day)
		assert.equal(
			scanLogs(consoleLog)[0]?.errorCode,
			'seal-scan-wall-budget-exhausted',
		)
		assert.ok(
			!get.mock.calls.some(
				([key]) => key === sealedFullManifestKey(yesterday.day),
			),
		)
		assert.equal(alert.mock.calls.length, 0)
	} finally {
		clock.mockRestore()
		get.mockRestore()
		consoleLog.mockRestore()
	}
})

test('the late full-seal alert starts at 09:00 without blocking a quarter-hour retry', async () => {
	const consoleError = vi
		.spyOn(console, 'error')
		.mockImplementation(() => undefined)
	const consoleLog = vi
		.spyOn(console, 'log')
		.mockImplementation(() => undefined)
	const alert = vi.mocked(captureFullSealBlocked)
	alert.mockClear()
	const bucket = new MemoryBucket()
	const day = '2026-07-22'
	const seeded = await seedCompleteDay(bucket, day)
	usePacedOnlySources(seeded.env)
	await putPacedSeal(bucket, jobsSource, day)

	try {
		await sealRecentCompleteDays(seeded.env, new Date(`${day}T08:45:00Z`), 1)
		assert.equal(alert.mock.calls.length, 0)
		await sealRecentCompleteDays(seeded.env, new Date(`${day}T09:00:00Z`), 1)
		assert.deepEqual(alert.mock.calls, [
			[{ day, reason: 'full-seal-deadline-missed' }],
		])
		assert.ok(
			consoleError.mock.calls.some(([line]) =>
				String(line).includes('full-seal-deadline-missed'),
			),
		)
		await putPacedSeal(bucket, auditSource, day)
		await sealRecentCompleteDays(seeded.env, new Date(`${day}T09:15:00Z`), 1)
		assert.equal((await seeded.sealedManifest())?.payload.day, day)
		alert.mockClear()
		const get = vi.spyOn(bucket, 'get')
		await sealRecentCompleteDays(seeded.env, new Date(`${day}T10:00:00Z`), 1)
		assert.equal(alert.mock.calls.length, 0)
		assert.deepEqual(
			get.mock.calls.map(([key]) => key),
			[sealedFullManifestKey(day)],
		)
		get.mockRestore()
	} finally {
		alert.mockClear()
		consoleError.mockRestore()
		consoleLog.mockRestore()
	}
})

test('a scan with more work than its R2 call budget stops cleanly and the next run finishes', async () => {
	const consoleLog = vi
		.spyOn(console, 'log')
		.mockImplementation(() => undefined)
	const consoleError = vi
		.spyOn(console, 'error')
		.mockImplementation(() => undefined)
	const measure = new MemoryBucket()
	const measured = await seedCompleteDay(measure, '2026-07-22')
	const counter = createR2CallBudget(
		measure as unknown as R2Bucket,
		Number.MAX_SAFE_INTEGER,
	)
	await sealFullBackupDay(
		{ ...measured.env, BACKUP_BUCKET: counter.bucket },
		measured.day,
		new Date('2026-07-22T13:00:00.000Z'),
	)
	const oneDayCalls = counter.used()

	const bucket = new MemoryBucket()
	const today = await seedCompleteDay(bucket, '2026-07-22')
	const yesterday = await seedCompleteDay(bucket, '2026-07-21')
	const scheduledAt = new Date('2026-07-22T08:00:00.000Z')
	const budget = oneDayCalls + 3

	await sealRecentCompleteDays(today.env, scheduledAt, 2, budget)
	assert.equal((await today.sealedManifest())?.payload.day, today.day)
	assert.equal(await yesterday.sealedManifest(), null)
	assert.deepEqual(scanLogs(consoleLog), [
		{
			event: 'full-backup-seal-scan-stopped',
			status: 'success',
			day: yesterday.day,
			errorCode: 'r2-call-budget-exhausted',
			r2Calls: budget,
		},
	])
	assert.deepEqual(vi.mocked(captureFullSealBlocked).mock.calls, [
		[{ day: yesterday.day, reason: 'r2-call-budget-exhausted' }],
	])
	assert.equal(consoleError.mock.calls.length, 0)

	await sealRecentCompleteDays(today.env, scheduledAt, 2, budget)
	assert.equal((await yesterday.sealedManifest())?.payload.day, yesterday.day)
	assert.equal(scanLogs(consoleLog).length, 1)
	vi.restoreAllMocks()
	vi.mocked(captureFullSealBlocked).mockClear()
})

test('the Workers subrequest limit stops the scan without retrying or dispatching more calls', async () => {
	vi.spyOn(console, 'log').mockImplementation(() => undefined)
	const consoleError = vi
		.spyOn(console, 'error')
		.mockImplementation(() => undefined)
	const memory = new MemoryBucket()
	const today = await seedCompleteDay(memory, '2026-07-22', { blobCount: 200 })
	await seedCompleteDay(memory, '2026-07-21')
	await seedCompleteDay(memory, '2026-07-20')
	const blobPrefix = backupBlobKey('e'.repeat(64)).slice(0, -64)
	let limitReached = false
	let callsAfterLimit = 0
	const limited = new Proxy(memory, {
		get(target, property, receiver) {
			const value = Reflect.get(target, property, receiver) as unknown
			if (
				typeof value !== 'function' ||
				!['head', 'get', 'put', 'list', 'delete'].includes(String(property))
			) {
				return value
			}
			return async (...args: Array<unknown>) => {
				if (property === 'head' && String(args[0]).startsWith(blobPrefix)) {
					limitReached = true
				}
				if (limitReached) {
					callsAfterLimit += 1
					throw new Error(
						'Too many API requests by single Worker invocation. To configure this limit, refer to https://developers.cloudflare.com/workers/wrangler/configuration/#limits',
					)
				}
				return (value as (...input: Array<unknown>) => unknown).apply(
					target,
					args,
				)
			}
		},
	})

	await sealRecentCompleteDays(
		{ ...today.env, BACKUP_BUCKET: limited as unknown as R2Bucket },
		new Date('2026-07-22T13:00:00.000Z'),
		3,
	)

	// Only the blob HEADs already in flight (pool of 32) fail; none of the
	// other 168 blobs, no retries, and no later days.
	assert.ok(callsAfterLimit <= 32, `${callsAfterLimit} calls after the limit`)
	const stopped = scanLogs(consoleError)
	assert.equal(stopped.length, 1)
	assert.equal(stopped[0]?.day, today.day)
	assert.equal(stopped[0]?.errorCode, 'worker-subrequest-limit')
	assert.deepEqual(vi.mocked(captureSealScanSubrequestLimit).mock.calls, [
		[{ day: today.day, r2Calls: stopped[0]?.r2Calls }],
	])
	assert.equal(await today.sealedManifest(), null)
	vi.restoreAllMocks()
})

test('resumable blob verification checkpoints batches so large days converge across scans', async () => {
	const consoleLog = vi
		.spyOn(console, 'log')
		.mockImplementation(() => undefined)
	const consoleError = vi
		.spyOn(console, 'error')
		.mockImplementation(() => undefined)
	const bucket = new MemoryBucket()
	const requestedBlobs = sealBlobVerifyBatchSize * 2 + 120
	const expectedUniqueBlobs = new Set(
		Array.from({ length: requestedBlobs }, (_, i) =>
			i.toString(16).padStart(64, 'e'),
		),
	).size
	const remainingAfterTwoBatches =
		expectedUniqueBlobs - sealBlobVerifyBatchSize * 2
	const seeded = await seedCompleteDay(bucket, '2026-07-23', {
		blobCount: requestedBlobs,
	})
	const scheduledAt = new Date('2026-07-23T08:00:00.000Z')
	const blobPrefix = backupBlobKey('a'.repeat(64)).slice(0, -64)
	const headSpy = vi.spyOn(bucket, 'head')

	// Budget allows copying staged files plus one batch of blob HEADs,
	// so two batches + remainder requires three scans to converge.
	const perScanBudget = sealBlobVerifyBatchSize + 80
	await sealRecentCompleteDays(seeded.env, scheduledAt, 1, perScanBudget)
	assert.equal(await seeded.sealedManifest(), null)
	const checkpoint1 = await bucket.get(
		stagingSealBlobVerificationKey(seeded.day),
	)
	assert.ok(checkpoint1 !== null)
	const parsed1 = (await checkpoint1.json()) as {
		verifiedCount: number
		total: number
	}
	assert.equal(parsed1.verifiedCount, sealBlobVerifyBatchSize)
	assert.equal(parsed1.total, expectedUniqueBlobs)

	// Second scan resumes from verifiedCount and advances another batch.
	headSpy.mockClear()
	await sealRecentCompleteDays(seeded.env, scheduledAt, 1, perScanBudget)
	assert.equal(await seeded.sealedManifest(), null)
	const checkpoint2 = await bucket.get(
		stagingSealBlobVerificationKey(seeded.day),
	)
	assert.ok(checkpoint2 !== null)
	const parsed2 = (await checkpoint2.json()) as { verifiedCount: number }
	assert.equal(parsed2.verifiedCount, sealBlobVerifyBatchSize * 2)

	// Third scan verifies only the remaining blobs and seals the day.
	headSpy.mockClear()
	await sealRecentCompleteDays(seeded.env, scheduledAt, 1, perScanBudget)
	assert.equal((await seeded.sealedManifest())?.payload.day, seeded.day)
	const thirdScanBlobHeads = headSpy.mock.calls.filter(([key]) =>
		key.startsWith(blobPrefix),
	)
	assert.equal(thirdScanBlobHeads.length, remainingAfterTwoBatches)
	assert.equal(consoleError.mock.calls.length, 0)
	consoleLog.mockRestore()
	consoleError.mockRestore()
	vi.restoreAllMocks()
})

test.each([0, 1])(
	'a late sealer cannot rewind blob verification after %i prior batches',
	async (priorBatches) => {
		const bucket = new MemoryBucket()
		const day = '2026-07-23'
		const delayedCount = (priorBatches + 1) * sealBlobVerifyBatchSize
		const seeded = await seedCompleteDay(bucket, day, {
			blobCount: delayedCount + 120,
		})
		const checkpointKey = stagingSealBlobVerificationKey(day)
		const scan = () =>
			sealRecentCompleteDays(
				seeded.env,
				new Date(`${day}T08:00:00.000Z`),
				1,
				sealBlobVerifyBatchSize + 80,
			)
		if (priorBatches) await scan()
		const initial = await bucket.get(checkpointKey)
		assert.equal(
			(await initial?.json<{ verifiedCount: number }>())?.verifiedCount ?? 0,
			priorBatches * sealBlobVerifyBatchSize,
		)

		// Pause cron at its first PUT. The operator seals the entire day before
		// cron resumes with too little budget to verify another batch itself.
		const get = vi.spyOn(bucket, 'get')
		const put = bucket.put.bind(bucket)
		let raced = false
		vi.spyOn(bucket, 'put').mockImplementation(async (key, value, options) => {
			if (key === checkpointKey && !raced) {
				raced = true
				await seeded.seal('08:01')
			}
			return put(key, value, options)
		})
		await scan()
		assert.equal(raced, true)
		// One initial GET for each sealer and one conflict read.
		assert.equal(
			get.mock.calls.filter(([key]) => key === checkpointKey).length,
			3,
		)
		const final = await bucket.get(checkpointKey)
		assert.ok(final)
		const { verifiedCount, total } = await final.json<{
			verifiedCount: number
			total: number
		}>()
		assert.ok(total > delayedCount)
		assert.equal(verifiedCount, total)
		assert.equal(
			(await seeded.sealedManifest())?.payload.sealedAt,
			`${day}T08:01:00.000Z`,
		)
	},
)

test('a conflicting checkpoint for another hash list cannot skip verification or be overwritten', async () => {
	const consoleError = vi
		.spyOn(console, 'error')
		.mockImplementation(() => undefined)
	const bucket = new MemoryBucket()
	const day = '2026-07-24'
	const seeded = await seedCompleteDay(bucket, day, {
		blobCount: sealBlobVerifyBatchSize + 120,
	})
	const checkpointKey = stagingSealBlobVerificationKey(day)
	const blobKeys = [...new Set(bucket.puts.map(({ key }) => key))]
		.filter((key) =>
			key.startsWith(backupBlobKey('0'.repeat(64)).slice(0, -64)),
		)
		.sort()
	assert.ok(blobKeys.length > sealBlobVerifyBatchSize)
	const other = JSON.stringify({
		schemaVersion: 1,
		day,
		hashesDigest: '0'.repeat(64),
		total: blobKeys.length,
		verifiedCount: blobKeys.length,
	})
	bucket.raceOnNextPut(checkpointKey, other)
	await bucket.delete(blobKeys.at(-1)!)
	assert.deepEqual(await seeded.seal(), {
		kind: 'incomplete',
		day,
		reason: 'blob-missing',
	})
	assert.deepEqual(
		consoleError.mock.calls.map(([line]) => JSON.parse(String(line))),
		[
			{
				event: 'full-backup-seal-skipped',
				status: 'failure',
				day,
				errorCode: 'blob-missing',
			},
		],
	)
	consoleError.mockRestore()
	assert.equal(await (await bucket.get(checkpointKey))?.text(), other)
	assert.equal(await seeded.sealedManifest(), null)
})

test('corrupt or mismatched blob verification checkpoint is ignored and missing blobs are still detected', async () => {
	const consoleLog = vi
		.spyOn(console, 'log')
		.mockImplementation(() => undefined)
	const consoleWarn = vi
		.spyOn(console, 'warn')
		.mockImplementation(() => undefined)
	const consoleError = vi
		.spyOn(console, 'error')
		.mockImplementation(() => undefined)
	const bucket = new MemoryBucket()
	const seeded = await seedCompleteDay(bucket, '2026-07-24', { blobCount: 10 })
	const checkpointKey = stagingSealBlobVerificationKey(seeded.day)

	// Remove one referenced blob, then write a mismatched checkpoint claiming all
	// blobs were already verified.
	await bucket.delete(backupBlobKey('0'.padStart(64, 'e')))
	await bucket.put(
		checkpointKey,
		JSON.stringify({
			schemaVersion: 1,
			day: seeded.day,
			hashesDigest: '0'.repeat(64),
			total: 10,
			verifiedCount: 10,
		}),
	)

	const result = await sealFullBackupDay(
		seeded.env,
		seeded.day,
		new Date('2026-07-24T13:00:00.000Z'),
	)
	assert.deepEqual(result, {
		kind: 'incomplete',
		day: seeded.day,
		reason: 'blob-missing',
	})
	assert.equal(await seeded.sealedManifest(), null)

	// Corrupt JSON checkpoint is also ignored safely.
	await bucket.put(checkpointKey, '{not valid json')
	const resultCorrupt = await sealFullBackupDay(
		seeded.env,
		seeded.day,
		new Date('2026-07-24T13:00:00.000Z'),
	)
	assert.deepEqual(resultCorrupt, {
		kind: 'incomplete',
		day: seeded.day,
		reason: 'blob-missing',
	})
	assert.equal(consoleWarn.mock.calls.length, 1)
	assert.match(
		String(consoleWarn.mock.calls[0]?.[0]),
		/backup\.seal\.blob_checkpoint_invalid/,
	)
	consoleLog.mockRestore()
	consoleWarn.mockRestore()
	consoleError.mockRestore()
	vi.restoreAllMocks()
})
