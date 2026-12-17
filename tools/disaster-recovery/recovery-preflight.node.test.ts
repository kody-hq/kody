import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	buildSealedPacedChain,
	pacedTestSource,
	pacedTestTipDay,
	pacedTestBaseDay,
	pacedTestTable,
} from '@kody-internal/shared/backup-d1-paced-test-support.ts'
import {
	runPacedD1RestoreUnit,
	scanPacedD1TargetPage,
	pacedD1TargetPageSql,
} from '@kody-internal/shared/backup-d1-paced-materialize.ts'
import { loadVerifiedPacedD1NightChain } from '@kody-internal/shared/backup-d1-paced-read.ts'
import {
	pacedD1RetentionTierForDay,
	pacedD1SealedManifestKey,
} from '@kody-internal/shared/backup-d1-paced.ts'
import { backupStagingSchemaVersion } from '@kody-internal/shared/backup-staging.ts'
import {
	canonicalBackupFullManifestPayload,
	type BackupFullManifestPayload,
} from '@kody-internal/shared/backup-full-manifest.ts'
import { planPacedTargetRestore } from '../../packages/backup-control-plane/paced-d1-target-restore.ts'
import { assessRecovery } from './recovery-preflight.ts'
import { checkInvocationContinuity } from '../../packages/worker/src/run-records/invocation-recovery.ts'
const now = Date.parse('2026-11-16T11:00:00.000Z')
const clock = (minutes: number) =>
	new Date(now - minutes * 60_000).toISOString()

function frozenOwner() {
	const ownerId = 'owner-a'
	const snapshot = (minutes: number) => ({
		receivedAt: clock(minutes - 1),
		manifest: {
			user: { userId: ownerId },
			schemaVersion: 1,
			generatedAt: clock(minutes),
			sections: { run_records: { count: 2, warnings: [] as Array<string> } },
		},
		durableObjects: {
			runRecords: {
				runs: [] as Array<unknown>,
				workflowProjections: [],
				jobRunObservability: [],
				packageRunSuccesses: [],
				activationMilestones: [],
				truncated: false,
				nextStartAfter: null as string | null,
				packageInvocations: ['a', 'b'].map((id) => ({
					id,
					tokenId: 't',
					packageId: 'p',
					exportName: './send',
					idempotencyKey: 'private-' + id,
					requestHash: 'hash-' + id,
					createdAt: clock(500),
					updatedAt: clock(490),
					status: 'completed',
					responseJson: '{"status":200,"body":{"value":"private-response"}}' as
						| string
						| null,
				})),
			},
		},
	})
	return {
		ownerId,
		expectedKeys: 2,
		stoppedAt: clock(60),
		before: snapshot(55),
		after: snapshot(10),
	}
}

test('compares a frozen inventory without leaking keys, replay bodies, or changing newer live state', () => {
	const input = frozenOwner()
	const check = () => checkInvocationContinuity(input, now)
	const result = check()
	expect(result).toMatchObject({ coverage: 'full', covered: 2, stop: false })
	expect(JSON.stringify(result)).not.toContain('private-')
	expect(check()).toEqual(result)
	const page = input.after.durableObjects.runRecords
	const first = page.packageInvocations[0]!
	first.requestHash = 'different'
	expect(check()).toMatchObject({
		coverage: 'partial',
		covered: 1,
		changed: 1,
		stop: true,
	})
	first.requestHash = 'hash-a'
	first.updatedAt = clock(20)
	expect(check()).toMatchObject({ changed: 1, stop: true })
	expect(first.updatedAt).toBe(clock(20))
	first.status = 'in_progress'
	expect(check()).toMatchObject({ pending: 1, stop: true })
	first.responseJson = null
	expect(check()).toMatchObject({ pending: 1, stop: true })
	page.packageInvocations.shift()
	input.after.manifest.sections.run_records.count--
	expect(check()).toMatchObject({ missing: 1, covered: 1, stop: true })
})

test('a matching terminal failure fences the key, a status change does not match', () => {
	const input = frozenOwner()
	const first = input.before.durableObjects.runRecords.packageInvocations[0]!
	const after = input.after.durableObjects.runRecords.packageInvocations[0]!
	first.status = after.status = 'failed'
	first.responseJson = after.responseJson = JSON.stringify({
		status: 500,
		body: { ok: false },
	})
	expect(checkInvocationContinuity(input, now)).toMatchObject({
		coverage: 'full',
		covered: 2,
		failed: 1,
		pending: 0,
		stop: false,
	})
	after.status = 'completed'
	expect(checkInvocationContinuity(input, now)).toMatchObject({
		coverage: 'partial',
		covered: 1,
		failed: 0,
		changed: 1,
		stop: true,
	})
})

test('bounds the complete inventory to one existing RunLog page', () => {
	const input = frozenOwner()
	for (const file of [input.before, input.after]) {
		const rows = file.durableObjects.runRecords.packageInvocations
		for (let i = rows.length; i < 100; i++)
			rows.push({ ...rows[0]!, id: String(i), idempotencyKey: String(i) })
		file.manifest.sections.run_records.count = rows.length
	}
	input.expectedKeys = 100
	expect(checkInvocationContinuity(input, now)).toMatchObject({
		coverage: 'full',
		covered: 100,
		stop: false,
	})
	input.after.durableObjects.runRecords.runs.push({})
	input.after.manifest.sections.run_records.count++
	expect(checkInvocationContinuity(input, now)).toMatchObject({
		coverage: 'unknown',
		stop: true,
	})
})

test('oversized completed results still fence delivery, corrupt rows and writes after freeze stop it', () => {
	const input = frozenOwner()
	const before = input.before.durableObjects.runRecords.packageInvocations[0]!
	const after = input.after.durableObjects.runRecords.packageInvocations[0]!
	before.responseJson = after.responseJson = null
	expect(checkInvocationContinuity(input, now)).toMatchObject({
		coverage: 'full',
		stop: false,
	})
	for (const status of [0, 100, 204, 205, 304, 600]) {
		before.responseJson = after.responseJson = JSON.stringify({
			status,
			body: {},
		})
		expect(checkInvocationContinuity(input, now)).toMatchObject({
			changed: 1,
			stop: true,
		})
	}
	before.responseJson = after.responseJson = 'truncated'
	expect(checkInvocationContinuity(input, now)).toMatchObject({
		changed: 1,
		stop: true,
	})
	before.responseJson = after.responseJson = null
	before.updatedAt = after.updatedAt = clock(58)
	expect(checkInvocationContinuity(input, now)).toMatchObject({
		changed: 1,
		stop: true,
	})
})

test('gaps, expiry, ownership, incomplete pages and a sealed index cannot certify continuity', () => {
	const input = frozenOwner()
	const check = () => checkInvocationContinuity(input, now)
	expect(checkInvocationContinuity({ runLogIndex: {} }, now)).toMatchObject({
		coverage: 'unknown',
		stop: true,
	})
	input.before.manifest.generatedAt = clock(65)
	expect(check()).toMatchObject({ gapMs: 300000, stop: true })
	input.before.manifest.generatedAt = clock(55)
	expect(checkInvocationContinuity(input, now + 86_400_000)).toMatchObject({
		stale: true,
		stop: true,
	})
	for (const snapshot of [input.before, input.after]) {
		snapshot.durableObjects.runRecords.packageInvocations[0]!.createdAt = clock(
			90 * 1440,
		)
	}
	expect(check()).toMatchObject({ expired: 1, stop: true })
	input.after.manifest.user.userId = 'other'
	expect(check()).toMatchObject({ coverage: 'unknown', stop: true })
	input.after.manifest.user.userId = input.ownerId
	const page = input.before.durableObjects.runRecords
	page.truncated = true
	expect(check()).toMatchObject({ coverage: 'unknown', stop: true })
	page.truncated = false
	page.nextStartAfter = 'invocation-ledger:a'
	expect(check()).toMatchObject({ coverage: 'unknown', stop: true })
	page.nextStartAfter = null
	page.packageInvocations.pop()
	expect(check()).toMatchObject({ coverage: 'unknown', stop: true })
})

async function rehearsal(day: string = pacedTestTipDay, emptyBaseDay?: string) {
	const { id, name } = pacedTestSource
	const { reader, objects } = await buildSealedPacedChain(
		emptyBaseDay ? { emptyBaseDay } : undefined,
	)
	const plan = await planPacedTargetRestore({
		reader,
		source: pacedTestSource,
		day,
		missingCode: 'missing-fixture',
		step: { do: async <T>(_name: string, run: () => Promise<T>) => run() },
	})
	// The import counts materialized rows. Touched base rows are skipped
	// and the delta unit emits the last surviving value for each changed key.
	const chain = await loadVerifiedPacedD1NightChain({
		reader,
		source: pacedTestSource,
		day,
	})
	using target = new DatabaseSync(':memory:')
	let importedRows = 0
	for (const unit of plan.units) {
		const result = await runPacedD1RestoreUnit({
			reader,
			source: pacedTestSource,
			chain,
			unit,
			maxChunkBytes: 1024,
			importChunk: async (sql) => target.exec(sql),
		})
		if (result.table === pacedTestTable) importedRows += result.rows
	}
	const planned = plan.tables[0]!
	const query = {
		table: planned.table,
		cols: planned.cols,
		afterRowid: null,
		limit: 10,
	}
	const scan = await scanPacedD1TargetPage({
		cols: planned.cols,
		rows: target.prepare(pacedD1TargetPageSql(query)).all(),
		limit: query.limit,
		scan: { count: 0, checksum: '0'.repeat(16), lastRowid: null, done: false },
	})
	expect(scan.done).toBe(true)
	const manifestKey = pacedD1SealedManifestKey(
		pacedD1RetentionTierForDay(day),
		id,
		day,
	)
	const raw = objects.get(manifestKey)!
	const { publicKey, privateKey } = generateKeyPairSync('ed25519')
	const signing = { algorithm: 'Ed25519' as const, keyId: 'dr-test' }
	const keys = {
		schemaVersion: 1 as const,
		keys: [
			{
				...signing,
				publicKeyPem: publicKey
					.export({ format: 'pem', type: 'spki' })
					.toString(),
			},
		],
	}
	const indexes = (prefix: string) => {
		const file = (suffix: string) => ({
			objectKey: `${prefix}/${day}/${suffix}`,
			bytes: 2,
			sha256: createHash('sha256').update(suffix).digest('hex'),
		})
		return {
			mailboxIndex: file('mailbox-index.json'),
			runLogIndex: file('run-log-index.json'),
			storageIndex: file('storage-index.json'),
			artifactsIndex: file('artifacts-index.json'),
			r2Indexes: {
				'email-blobs': file('r2-index/email-blobs.ndjson'),
				'community-assets': file('r2-index/community-assets.ndjson'),
			},
		}
	}
	const payload: BackupFullManifestPayload = {
		schemaVersion: 3,
		day,
		signing,
		buildCommit: 'build',
		sealedAt: clock(420),
		...indexes('daily/full'),
		d1Paced: [
			{
				databaseId: id,
				databaseName: name,
				manifestKey,
				manifestSha256: createHash('sha256').update(raw).digest('hex'),
			},
		],
	}
	const signature = {
		...signing,
		value: sign(
			null,
			Buffer.from(canonicalBackupFullManifestPayload(payload)),
			privateKey,
		).toString('base64'),
	}
	const { r2Indexes, ...remaining } = indexes('daily/full')
	const checks = Object.fromEntries(
		Object.entries({ ...remaining, ...r2Indexes }).map(([lane, file]) => [
			lane,
			{ expected: 1, verified: 1, indexSha256: file.sha256 },
		]),
	)
	const table = {
		table: pacedTestTable,
		manifestCount: planned.manifestCount,
		targetCount: scan.count,
		manifestChecksum: planned.manifestChecksum,
		targetChecksum: scan.checksum,
		ok: true,
		importedRows,
	}
	const source = {
		databaseId: id,
		databaseName: name,
		targetDatabaseId: 'isolated',
		phase: 'passed',
		chainDays: plan.chainDays,
		unitsDone: plan.units.length,
		unitsTotal: plan.units.length,
		quickCheck: 'ok',
		keptForInspection: false,
		error: null,
		tables: [table],
	}
	const input = {
		day,
		manifest: { schemaVersion: 3, payload, signature },
		nights: {
			[id]: raw,
			...Object.fromEntries(
				chain.slice(0, -1).map(({ key }) => [key, objects.get(key)!]),
			),
		},
		summary: {
			schemaVersion: backupStagingSchemaVersion,
			day,
			startedAt: clock(610),
			completedAt: clock(460),
			buildCommit: 'build',
			blobsWritten: 1,
			blobsReused: 0,
			warnings: [] as Array<string>,
			...indexes('staging'),
		},
		drill: {
			day,
			runId: `paced-drill-${day}-${Date.parse(clock(300))}`,
			status: 'passed',
			updatedAt: clock(250),
			sources: [source],
		},
		checks,
		mailbox: {
			done: true,
			verified: true,
			warnings: [],
			progress: {
				phase: 'done',
				day,
				totalOwners: 1,
				ownersPassed: 1,
				ownerIndex: 1,
				ownersMismatched: 0,
			},
		},
		expectedOwners: ['owner-a'],
		keyed: [frozenOwner()],
		unresolvedEffects: 0,
		startedAt: clock(300),
		verifiedAt: clock(5),
	}
	return {
		input,
		table,
		assess: (data: unknown = input, at = now) =>
			assessRecovery(data, at, keys, [pacedTestSource]),
	}
}

test('ties signed paced tips to complete table results and checks the separate store receipts', async () => {
	const { input, table, assess } = await rehearsal()
	expect(await assess()).toMatchObject({
		stop: false,
		d1Verified: true,
		withinRpo: true,
		elapsedMs: 295 * 60000,
		keyedVerified: true,
	})
	expect(await assess(input, now + 15 * 3600000)).toMatchObject({
		stop: true,
		withinRpo: false,
	})
	expect(await assess({ ...input, mailbox: undefined })).toMatchObject({
		d1Verified: true,
		stop: true,
	})
	expect(await assess({ ...input, keyed: [] })).toMatchObject({
		d1Verified: true,
		keyedVerified: false,
		stop: true,
	})
	expect(await assess({ ...input, expectedOwners: ['owner-b'] })).toMatchObject(
		{
			keyedVerified: false,
			stop: true,
		},
	)
	expect((await assess({ ...input, unresolvedEffects: 1 })).stop).toBe(true)
	expect((await assess({ ...input, verifiedAt: undefined })).stop).toBe(true)
	expect(await assess({ ...input, nights: {} })).toMatchObject({
		d1Verified: false,
		stop: true,
	})
	expect((await assess({ ...input, checks: {} })).stop).toBe(true)
	expect(
		(
			await assess({
				...input,
				keyed: [...input.keyed, ...input.keyed],
				expectedOwners: ['owner-a', 'owner-a'],
			})
		).keyedVerified,
	).toBe(false)
	const source = input.drill.sources[0]!
	const units = source.unitsTotal
	// The two delta upserts cannot supply all four rows without a base unit.
	for (const incomplete of [2, 3]) {
		source.unitsDone = source.unitsTotal = incomplete
		expect(await assess()).toMatchObject({
			databases: [{ manifestChainVerified: true, minimumUnits: 4 }],
			d1Verified: false,
			stop: true,
		})
	}
	source.unitsTotal = units
	expect(await assess()).toMatchObject({ d1Verified: false, stop: true })
	source.unitsDone = units
	const target = source.targetDatabaseId
	source.targetDatabaseId = source.databaseId
	expect((await assess()).d1Verified).toBe(false)
	source.targetDatabaseId = target
	source.chainDays = [input.day]
	expect((await assess()).d1Verified).toBe(false)
	source.chainDays = [pacedTestBaseDay, input.day]
	input.mailbox.progress.ownersPassed = 0
	expect((await assess()).stop).toBe(true)
	input.mailbox.progress.ownersPassed = 1
	expect((await assess()).stop).toBe(false)
	input.checks['artifactsIndex']!.verified = 0
	expect(
		(await assess()).stores.find((s) => s.name === 'artifactsIndex')?.matched,
	).toBe(false)
	input.summary.warnings.push('storage dump failed')
	expect((await assess()).stores.every((s) => !s.matched)).toBe(true)
	table.targetChecksum = '0'.repeat(16)
	expect((await assess()).d1Verified).toBe(false)
	table.targetChecksum = table.manifestChecksum
	input.drill.sources[0]!.tables = []
	expect((await assess()).d1Verified).toBe(false)
	input.manifest.payload.day = '2026-11-15'
	await expect(assess()).rejects.toThrow('Invalid seal')
	await expect(
		assess({ ...input, manifest: { schemaVersion: 2 } }),
	).rejects.toThrow(/REST-era/)
})

test('an out-of-order drill has no elapsed time even when verification follows the last update', async () => {
	const { input, assess } = await rehearsal()
	input.drill.updatedAt = clock(360)
	for (const verifiedAt of [clock(360), clock(5)]) {
		expect(await assess({ ...input, verifiedAt })).toMatchObject({
			stop: true,
			d1Verified: false,
			elapsedMs: null,
		})
	}
})

test('an independently counted empty ledger still needs both complete frozen inventories', async () => {
	const { input, assess } = await rehearsal()
	const owner = input.keyed[0]!
	owner.expectedKeys = 0
	expect((await assess()).stop).toBe(true)
	for (const file of [owner.before, owner.after]) {
		file.durableObjects.runRecords.packageInvocations = []
		file.manifest.sections.run_records.count = 0
	}
	expect(await assess()).toMatchObject({
		keyedVerified: true,
		keyed: [{ coverage: 'full', expectedKeys: 0, covered: 0 }],
		stop: false,
	})
	for (const invalid of [
		{ expectedKeys: undefined },
		{ expectedKeys: 1 },
		{ before: undefined },
		{ after: undefined },
		{ after: frozenOwner().after },
		{ stoppedAt: clock(40) },
	]) {
		expect(
			await assess({ ...input, keyed: [{ ...owner, ...invalid }] }),
		).toMatchObject({
			keyedVerified: false,
			stop: true,
		})
	}
	owner.before.durableObjects.runRecords.truncated = true
	expect(await assess()).toMatchObject({ keyedVerified: false, stop: true })
})

test('an inconsistent drill import count or target blocks rehearsal even with matching final checksums', async () => {
	const { input, table, assess } = await rehearsal()
	expect(table.importedRows).toBe(4)
	for (const rows of [0, 3, 5, 6]) {
		table.importedRows = rows
		expect(await assess()).toMatchObject({ d1Verified: false, stop: true })
	}
	table.importedRows = 4
	const source = input.drill.sources[0]!
	for (const target of ['   ', ' ' + source.databaseId.toUpperCase() + ' ']) {
		source.targetDatabaseId = target
		expect(await assess()).toMatchObject({ d1Verified: false, stop: true })
	}
})

test('a full base ends the verified chain and needs a unit for its populated table', async () => {
	const { input, assess } = await rehearsal(pacedTestBaseDay)
	// The older base is intact but does not satisfy the service RPO.
	expect(await assess()).toMatchObject({
		d1Verified: true,
		withinRpo: false,
		stop: true,
	})
	const source = input.drill.sources[0]!
	source.chainDays.unshift('2026-11-14')
	expect((await assess()).d1Verified).toBe(false)
	source.chainDays.shift()
	source.unitsDone = source.unitsTotal = 3
	expect((await assess()).d1Verified).toBe(false)
})

test('an invented earlier drill day cannot reduce the minimum for a populated base', async () => {
	const { input, assess } = await rehearsal()
	const source = input.drill.sources[0]!
	source.chainDays.unshift('2026-11-14')
	for (const units of [3, 4]) {
		source.unitsDone = source.unitsTotal = units
		expect(await assess()).toMatchObject({ d1Verified: false, stop: true })
	}
})

test('a real three-night chain can import every row from deltas with no base unit', async () => {
	const { input, assess, table } = await rehearsal(
		pacedTestTipDay,
		'2026-11-14',
	)
	const source = input.drill.sources[0]!
	expect(source.chainDays).toEqual([
		'2026-11-14',
		pacedTestBaseDay,
		pacedTestTipDay,
	])
	expect(source.unitsTotal).toBe(3)
	expect(table.importedRows).toBe(4)
	expect(await assess()).toMatchObject({
		databases: [{ manifestChainVerified: true, minimumUnits: 3 }],
		d1Verified: true,
		stop: false,
	})
	for (const [key, raw] of Object.entries(input.nights)) {
		if (key === pacedTestSource.id) continue
		const nights = { ...input.nights }
		delete nights[key]
		expect(await assess({ ...input, nights })).toMatchObject({
			databases: [{ manifestChainVerified: false, minimumUnits: null }],
			d1Verified: false,
			stop: true,
		})
		nights[key] = raw + ' '
		expect(await assess({ ...input, nights })).toMatchObject({
			d1Verified: false,
			stop: true,
		})
	}
	source.chainDays.shift()
	expect(await assess()).toMatchObject({ d1Verified: false, stop: true })
})

test('a successful scoped Mailbox import cannot verify the full receipt', async () => {
	const { input, assess } = await rehearsal()
	const receipt = input.checks['mailboxIndex']!
	receipt.expected = receipt.verified = 2
	expect(await assess()).toMatchObject({ d1Verified: true, stop: true })
	const progress = input.mailbox.progress
	progress.ownerIndex = progress.ownersPassed = progress.totalOwners = 2
	expect((await assess()).stop).toBe(false)
})

test('only the post-recovery inventory must fall inside this rehearsal', async () => {
	const { input, assess } = await rehearsal()
	const owner = input.keyed[0]!
	owner.stoppedAt = clock(450)
	owner.before.manifest.generatedAt = clock(430)
	owner.before.receivedAt = clock(420)
	owner.after.manifest.generatedAt = clock(410)
	owner.after.receivedAt = clock(400)
	expect(checkInvocationContinuity(owner, now)).toMatchObject({
		coverage: 'full',
		stop: false,
	})
	expect(await assess(input)).toMatchObject({
		d1Verified: true,
		keyedVerified: false,
		keyed: [{ coverage: 'unknown', reason: 'outside_rehearsal' }],
		stop: true,
	})
	owner.after.manifest.generatedAt = input.startedAt
	owner.after.receivedAt = input.verifiedAt
	expect(await assess(input)).toMatchObject({
		keyedVerified: true,
		stop: false,
	})
	owner.after.manifest.generatedAt = input.verifiedAt
	expect(await assess(input)).toMatchObject({
		keyedVerified: true,
		stop: false,
	})
	owner.after.manifest.generatedAt = clock(4)
	owner.after.receivedAt = clock(4)
	expect(await assess(input)).toMatchObject({
		keyedVerified: false,
		stop: true,
	})
})

test('full-file capture must finish before verification, independently of its start', async () => {
	const { input, assess } = await rehearsal()
	const owner = input.keyed[0]!
	owner.after.receivedAt = input.verifiedAt
	expect(await assess()).toMatchObject({ stop: false, keyedVerified: true })
	owner.after.receivedAt = clock(4)
	expect(await assess()).toMatchObject({
		stop: true,
		keyedVerified: false,
		keyed: [{ coverage: 'unknown', reason: 'outside_rehearsal' }],
	})
	owner.after.receivedAt = input.verifiedAt
	for (const invalid of [
		{ after: { ...owner.after, receivedAt: undefined } },
		{ before: { ...owner.before, receivedAt: undefined } },
		{ after: { ...owner.after, receivedAt: clock(11) } },
		{
			before: { ...owner.before, receivedAt: owner.after.manifest.generatedAt },
		},
	]) {
		const inventory = { ...owner, ...invalid }
		expect(checkInvocationContinuity(inventory, now)).toMatchObject({
			coverage: 'unknown',
			stop: true,
		})
		expect(await assess({ ...input, keyed: [inventory] })).toMatchObject({
			stop: true,
			keyedVerified: false,
		})
	}
})

test('no rehearsal boundary rounds a late timestamp down to the same millisecond', async () => {
	const { input, assess } = await rehearsal()
	const owner = input.keyed[0]!
	const late = (bound: string) => bound.replace('.000Z', '.000001Z')
	const seconds = input.verifiedAt.replace('.000Z', '')
	for (const suffix of ['Z', '.000Z', '.000000Z']) {
		owner.after.receivedAt = seconds + suffix
		expect((await assess()).stop).toBe(false)
	}
	owner.after.receivedAt = late(input.verifiedAt)
	expect(await assess()).toMatchObject({ keyedVerified: false, stop: true })
	expect(checkInvocationContinuity(owner, now)).toMatchObject({
		coverage: 'unknown',
		stop: true,
	})
	owner.after.receivedAt = clock(9)
	owner.after.manifest.generatedAt = late(owner.after.receivedAt)
	expect(await assess()).toMatchObject({ keyedVerified: false, stop: true })
	owner.after.manifest.generatedAt = owner.after.receivedAt
	expect((await assess()).stop).toBe(false)
	for (const change of [
		{ drill: { ...input.drill, updatedAt: late(input.verifiedAt) } },
		{ verifiedAt: late(clock(0)) },
		{ startedAt: late(input.startedAt) },
	]) {
		expect(await assess({ ...input, ...change })).toMatchObject({
			stop: true,
			elapsedMs: null,
		})
	}
})

test('a drill from another backup day or with an invalid run ID supplies no duration', async () => {
	const { input, assess, table } = await rehearsal()
	const runId = input.drill.runId
	const other = runId.replace(input.day, pacedTestBaseDay)
	for (const drill of [
		{ ...input.drill, day: pacedTestBaseDay, runId: other },
		{ ...input.drill, runId: other },
		{ ...input.drill, runId: runId.replace('paced-drill-', '') },
	]) {
		expect(await assess({ ...input, drill })).toMatchObject({
			d1Verified: false,
			elapsedMs: null,
			stop: true,
		})
	}
	table.targetCount++
	expect(await assess()).toMatchObject({
		d1Verified: false,
		elapsedMs: 295 * 60_000,
		stop: true,
	})
})

test('only an explicitly verified empty owner scope can clear without inventories', async () => {
	const { input, assess } = await rehearsal()
	const empty = {
		...input,
		expectedOwners: [],
		keyed: [],
		verifiedEmptyKeyedScope: true,
	}
	expect(await assess(empty)).toMatchObject({
		keyedVerified: true,
		keyed: [],
		stop: false,
	})
	for (const invalid of [
		{ expectedOwners: undefined },
		{ keyed: undefined },
		{ keyed: input.keyed },
		{ expectedOwners: input.expectedOwners },
		{ expectedOwners: input.expectedOwners, keyed: input.keyed },
		{ verifiedEmptyKeyedScope: false },
		{ verifiedEmptyKeyedScope: undefined },
	]) {
		expect(await assess({ ...empty, ...invalid })).toMatchObject({
			keyedVerified: false,
			stop: true,
		})
	}
	expect((await assess({ ...empty, unresolvedEffects: 1 })).stop).toBe(true)
	expect((await assess({ ...empty, mailbox: undefined })).stop).toBe(true)
})
