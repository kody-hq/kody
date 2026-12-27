import { DatabaseSync } from 'node:sqlite'
import v8 from 'node:v8'
import vm from 'node:vm'
import { expect, test, vi } from 'vitest'
import {
	pacedD1BackupSchemaVersion,
	pacedD1RetentionTierForDay,
	pacedD1SealedDataKey,
	pacedD1SealedDataPartKey,
	pacedD1SealedIndexKey,
	pacedD1SealedIndexPartKey,
	pacedD1SealedManifestKey,
	type PacedD1NightManifest,
	type PacedD1TableManifest,
} from '@kody-internal/shared/backup-d1-paced.ts'
import {
	parsePacedD1DataLine,
	sha256HexOfBytes,
} from '@kody-internal/shared/backup-d1-paced-encode.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import type { DrBackupS3Client } from '#worker/dr/backup-s3.ts'
import { runD1PacedRestoreDrillTick } from '#worker/dr/d1-paced-restore-drill.ts'
import {
	pruneD1PacedRestoreDrillKeys,
	readD1PacedRestoreDrillSources,
	readLatestD1PacedRestoreDrill,
} from '#worker/dr/d1-paced-restore-drill-progress.ts'
import { applyDrillProgressMigration } from '#worker/dr/d1-paced-backup.test-support.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'

/**
 * Realistic-size memory harness for the weekly drill. The Nov 1 2026 drill
 * OOMed (128 MB isolate) on APP_DB; this replays a ~150 MB parts-backed full
 * base plus a delta night and asserts retained heap stays bounded by one part,
 * not the table size.
 */

v8.setFlagsFromString('--expose-gc')
const gc = vm.runInNewContext('gc') as () => void

const sourceId = '8c1014d1-6b41-4695-a0a2-159071f0f919'
const baseDay = '2026-10-30'
const tipDay = '2026-10-31'
const table = 'big_rows'
const partCount = 100
const rowsPerPart = 3_000
const baseRows = partCount * rowsPerPart
// ~500-byte rows -> ~1.5 MB per part (pacedD1BackupDefaultMaxPageBytes).
const rowPadding = 'x'.repeat(460)
const deltaUpserts = 20_000
const deltaDeletes = 5_000
const deltaAdds = 10_000

const mask = 0xffffffffffffffffn
const encoder = new TextEncoder()
const zeroHash = '0'.repeat(64)

function rowHash(rowid: number, version: number) {
	let value =
		BigInt(rowid) * 0x9e3779b97f4a7c15n + BigInt(version) * 0xbf58476d1ce4e5b9n
	value = (value ^ (value >> 31n)) & mask
	return value
}

function upsertLine(rowid: number, version: number) {
	const h = `${rowHash(rowid, version).toString(16).padStart(16, '0')}${'0'.repeat(48)}`
	return `U\t${h}\t[${rowid}]\t[${rowid},"v${version}-${rowPadding}"]`
}

/**
 * Lines are newline-prefixed (except the first) so every part boundary splits
 * a line terminator into the next part, exercising the residual carry.
 */
function basePartText(partIndex: number) {
	const lines: Array<string> = []
	const first = partIndex * rowsPerPart + 1
	for (let rowid = first; rowid < first + rowsPerPart; rowid += 1) {
		lines.push(upsertLine(rowid, 1))
	}
	const body = lines.join('\n')
	const prefixed = partIndex === 0 ? body : `\n${body}`
	return partIndex === partCount - 1 ? `${prefixed}\n` : prefixed
}

function deltaText() {
	const lines: Array<string> = []
	for (let rowid = 1; rowid <= deltaUpserts; rowid += 1) {
		lines.push(upsertLine(rowid, 2))
	}
	for (let rowid = baseRows - deltaDeletes + 1; rowid <= baseRows; rowid += 1) {
		lines.push(`D\t[${rowid}]`)
	}
	for (let rowid = baseRows + 1; rowid <= baseRows + deltaAdds; rowid += 1) {
		lines.push(upsertLine(rowid, 2))
	}
	return `${lines.join('\n')}\n`
}

function expectedTip() {
	let sum = 0n
	let count = 0
	const add = (rowid: number, version: number) => {
		sum = (sum + rowHash(rowid, version)) & mask
		count += 1
	}
	for (let rowid = 1; rowid <= baseRows - deltaDeletes; rowid += 1) {
		add(rowid, rowid <= deltaUpserts ? 2 : 1)
	}
	for (let rowid = baseRows + 1; rowid <= baseRows + deltaAdds; rowid += 1) {
		add(rowid, 2)
	}
	return { count, checksum: sum.toString(16).padStart(16, '0') }
}

type Generated = () => Uint8Array

/** S3 whose large part bodies are generated on read (never stored). */
async function createProceduralS3(fixture?: {
	base: Array<string>
	delta: Array<string>
	expected: { count: number; checksum: string }
}) {
	const objects = new Map<string, Generated>()
	const heapSamples: Array<number> = []
	const readParts: Array<{ day: string; part: number }> = []
	const putStatic = (key: string, text: string) => {
		const bytes = encoder.encode(text)
		objects.set(key, () => bytes)
	}
	const tableManifest = (
		mode: 'full' | 'delta',
		values: Partial<PacedD1TableManifest>,
	): PacedD1TableManifest => ({
		mode,
		schemaHash: zeroHash,
		sql: `CREATE TABLE ${table} (id INTEGER PRIMARY KEY, body TEXT)`,
		cols: ['id', 'body'],
		pk: ['rowid'],
		declaredPk: ['id'],
		count: 0,
		checksum: '0'.repeat(16),
		upserts: 0,
		deletes: 0,
		dataSha256: zeroHash,
		indexSha256: zeroHash,
		...values,
	})
	const manifestFor = (
		day: string,
		prevDay: string | null,
		prevManifestSha256: string | null,
		tables: Record<string, PacedD1TableManifest>,
	): PacedD1NightManifest => ({
		schemaVersion: pacedD1BackupSchemaVersion,
		databaseName: 'kody',
		databaseId: sourceId,
		day,
		retentionTier: pacedD1RetentionTierForDay(day),
		startedAt: `${day}T01:00:00.000Z`,
		finishedAt: `${day}T02:00:00.000Z`,
		prevDay,
		prevManifestSha256,
		schemaHash: zeroHash,
		schemaStableDuringWalk: true,
		timeTravelBookmark: null,
		extras: [],
		sqliteSequence: [],
		tables,
		stats: {
			wallMs: 0,
			queries: 0,
			rowsRead: 0,
			d1RowsRead: 0,
			bytesOut: 0,
			queryMs: { p50: 0, p95: 0, p99: 0, max: 0, sum: 0 },
			dbTimeShare: 0,
		},
		shadow: false,
	})

	async function putPartsNight(input: {
		day: string
		parts: Array<() => string>
	}) {
		const tier = pacedD1RetentionTierForDay(input.day)
		const dataDigests: Array<string> = []
		const indexDigests: Array<string> = []
		for (const [index, part] of input.parts.entries()) {
			dataDigests.push(await sha256HexOfBytes(encoder.encode(part())))
			const indexBytes = encoder.encode(`index-${input.day}-${index}\n`)
			indexDigests.push(await sha256HexOfBytes(indexBytes))
			objects.set(
				pacedD1SealedDataPartKey(tier, sourceId, input.day, table, index),
				() => {
					readParts.push({ day: input.day, part: index })
					if (!fixture) {
						gc()
						heapSamples.push(process.memoryUsage().heapUsed)
					}
					return encoder.encode(part())
				},
			)
			objects.set(
				pacedD1SealedIndexPartKey(tier, sourceId, input.day, table, index),
				() => indexBytes,
			)
		}
		const dataSha256 = await sha256Hex(`${dataDigests.join('\n')}\n`)
		const indexSha256 = await sha256Hex(`${indexDigests.join('\n')}\n`)
		const pointer = (kind: 'data' | 'index') =>
			JSON.stringify({
				schemaVersion: pacedD1BackupSchemaVersion,
				kind: 'paced-d1-parts',
				partCount: input.parts.length,
				dataSha256,
				indexSha256,
				dataPartDigests: dataDigests,
				indexPartDigests: indexDigests,
				pointerFor: kind,
			})
		putStatic(
			pacedD1SealedDataKey(tier, sourceId, input.day, table),
			pointer('data'),
		)
		putStatic(
			pacedD1SealedIndexKey(tier, sourceId, input.day, table),
			pointer('index'),
		)
		return { dataSha256, indexSha256 }
	}

	const base = await putPartsNight({
		day: baseDay,
		parts:
			fixture?.base.map((text) => () => text) ??
			Array.from(
				{ length: partCount },
				(_, index) => () => basePartText(index),
			),
	})
	const baseManifest = JSON.stringify(
		manifestFor(baseDay, null, null, {
			[table]: tableManifest('full', { count: baseRows, ...base }),
		}),
	)
	putStatic(
		pacedD1SealedManifestKey(
			pacedD1RetentionTierForDay(baseDay),
			sourceId,
			baseDay,
		),
		baseManifest,
	)
	const deltaBody = fixture ? '' : deltaText()
	const delta = await putPartsNight({
		day: tipDay,
		parts: fixture?.delta.map((text) => () => text) ?? [() => deltaBody],
	})
	const expected = fixture?.expected ?? expectedTip()
	putStatic(
		pacedD1SealedManifestKey(
			pacedD1RetentionTierForDay(tipDay),
			sourceId,
			tipDay,
		),
		JSON.stringify(
			manifestFor(tipDay, baseDay, await sha256Hex(baseManifest), {
				[table]: tableManifest('delta', {
					count: expected.count,
					checksum: expected.checksum,
					upserts: deltaUpserts + deltaAdds,
					deletes: deltaDeletes,
					...delta,
				}),
			}),
		),
	)

	const client: DrBackupS3Client = {
		async head(key) {
			return objects.has(key)
				? { exists: true, status: 200, etag: '"x"' }
				: { exists: false, status: 404, etag: null }
		},
		async getText(key) {
			const object = objects.get(key)
			return object
				? { text: new TextDecoder().decode(object()), etag: '"x"' }
				: null
		},
		async getBytes(key) {
			return objects.get(key)?.() ?? null
		},
		async put(key, body) {
			const bytes = typeof body === 'string' ? encoder.encode(body) : body
			objects.set(key, () => bytes)
			return { etag: '"x"' }
		},
	}
	return { client, heapSamples, expected, readParts }
}

function createProgressDb(queries?: Array<string>) {
	const sqlite = new DatabaseSync(':memory:')
	applyDrillProgressMigration(sqlite)
	return createD1FromSqlite(sqlite, { queries })
}

test('scratch sweep seeks by primary key and retirement seeks by lease expiry', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyDrillProgressMigration(sqlite)
	const queries: Array<string> = []
	const day = '2026-11-07'
	const nowMs = Date.parse('2026-11-08T07:00:00Z')
	const nowIso = new Date(nowMs).toISOString()
	await pruneD1PacedRestoreDrillKeys(createD1FromSqlite(sqlite, { queries }), {
		day,
		expiredBefore: day,
		nowMs,
		nowIso,
	})

	const [retireSources, retireRun, sweep] = queries
	const explain = (sql: string, args: Array<string | number>) =>
		sqlite
			.prepare(`EXPLAIN QUERY PLAN ${sql}`)
			.all(...args)
			.map((row) => String(row['detail']))
	for (const query of [retireSources!, retireRun!]) {
		const plan = explain(query, [nowIso, nowIso, day, nowMs]).join('\n')
		expect(plan).toContain(
			'SEARCH dr_paced_restore_drill_runs USING INDEX dr_paced_restore_drill_running_expiry (<expr><?)',
		)
		expect(plan).not.toMatch(/SCAN dr_paced_restore_drill_runs\b/)
	}
	const plan = explain(sweep!, [day, 2_000]).join('\n')
	expect(plan).toContain(
		'SEARCH dr_paced_restore_drill_keys USING PRIMARY KEY (day=? AND database_id=? AND table_name=? AND key=?)',
	)
	expect(plan).not.toMatch(/SCAN (?:dr_paced_restore_drill_keys|k)\b/)
	expect(plan).not.toMatch(/SCAN (?:dr_paced_restore_drill_runs|r)\b/)
})

async function scratchCount(db: D1Database) {
	const row = await db
		.prepare('SELECT COUNT(*) AS count FROM dr_paced_restore_drill_keys')
		.first<{ count: number }>()
	return row?.count
}

function replayChecksum(base: Array<string>, delta: Array<string>) {
	const keys = new Map<number, bigint>()
	for (const parts of [base, delta]) {
		for (const line of parts.join('').split('\n').filter(Boolean)) {
			const row = parsePacedD1DataLine(line)
			const key = row.k[0] as number
			if (row.kind === 'D') keys.delete(key)
			else keys.set(key, BigInt(`0x${row.h.slice(0, 16)}`))
		}
	}
	let sum = 0n
	for (const hash of keys.values()) sum += hash
	return {
		count: keys.size,
		checksum: (sum & mask).toString(16).padStart(16, '0'),
	}
}

function drillEnv(appDb: D1Database) {
	return {
		DR_D1_PACED_RESTORE_DRILL_ENABLED: 'true',
		DR_BACKUP_ACCOUNT_ID: 'acct',
		DR_BACKUP_BUCKET_NAME: 'bucket',
		DR_BACKUP_ACCESS_KEY_ID: 'key',
		DR_BACKUP_SECRET_ACCESS_KEY: 'secret',
		DR_D1_PACED_SOURCES: JSON.stringify([
			{ binding: 'APP_DB', name: 'kody', id: sourceId },
		]),
		APP_DB: appDb,
	} as unknown as Env
}

test(
	'restore drill keeps retained heap bounded on a ~150 MB parts table',
	{ timeout: 120_000 },
	async () => {
		const { client, heapSamples, expected } = await createProceduralS3()
		const appDb = createProgressDb()
		const env = drillEnv(appDb)

		gc()
		const baseline = process.memoryUsage().heapUsed
		const run = () =>
			runD1PacedRestoreDrillTick({
				env,
				now: new Date(`${tipDay}T07:05:00.000Z`),
				s3: client,
				day: tipDay,
			})
		let ticks = 1
		let drill = await run()
		for (; !drill.complete && ticks < 20; ticks += 1) {
			drill = await run()
		}

		expect(ticks).toBe(1)
		expect(drill).toMatchObject({
			complete: true,
			sourcesChecked: 1,
			sourcesOk: 1,
		})
		expect(drill.sources[0]?.tables[0]).toMatchObject({
			table,
			manifestCount: expected.count,
			restoredCount: expected.count,
			ok: true,
		})
		// One sample per data part read (100 base parts + 1 delta part).
		expect(heapSamples).toHaveLength(partCount + 1)
		const peakRetainedMb = (Math.max(...heapSamples) - baseline) / 1024 / 1024
		const totalDataMb = (baseRows * upsertLine(1, 1).length) / 1024 / 1024
		expect(totalDataMb).toBeGreaterThan(140)
		// Worker isolates have 128 MB; the drill must not scale with table size.
		expect(peakRetainedMb).toBeLessThan(24)

		const progress = await readLatestD1PacedRestoreDrill(appDb)
		expect(progress?.run).toMatchObject({ day: tipDay, status: 'passed' })
		expect(progress?.sources[0]).toMatchObject({
			databaseName: 'kody',
			status: 'passed',
			activePhase: null,
		})
	},
)

test('sorted base without deltas never writes per-key scratch', async () => {
	const queries: Array<string> = []
	const appDb = createProgressDb(queries)
	const base = Array.from(
		{ length: 8 },
		(_, part) => basePartText(part) + (part === 7 ? '\n' : ''),
	)
	const expected = replayChecksum(base, [])
	const { client } = await createProceduralS3({ base, delta: [''], expected })
	const run = () =>
		runD1PacedRestoreDrillTick({
			env: drillEnv(appDb),
			now: new Date(`${tipDay}T07:05:00.000Z`),
			s3: client,
			day: tipDay,
			budgetRows: 1,
		})
	for (let i = 0; i < base.length; i++) {
		expect(await run()).toMatchObject({ complete: false })
		expect(await scratchCount(appDb)).toBe(0)
	}
	expect(await run()).toMatchObject({ complete: true, sourcesOk: 1 })
	expect(
		queries.some((query) =>
			query.startsWith('INSERT INTO dr_paced_restore_drill_keys'),
		),
	).toBe(false)
})

test('resumes delta and base parts after a killed tick leaves an expired lease', async () => {
	consoleError.mockImplementation(() => {})
	const expectedRows = [
		[1, 3],
		[3, 2],
		[5, 2],
		[6, 1],
	] as const
	const expected = {
		count: expectedRows.length,
		checksum: (
			expectedRows.reduce(
				(sum, [row, version]) => sum + rowHash(row, version),
				0n,
			) & mask
		)
			.toString(16)
			.padStart(16, '0'),
	}
	const fixture = {
		expected,
		base: [
			`${upsertLine(1, 1)}\n${upsertLine(4, 1)}\n${upsertLine(3, 1)}`,
			`\n${upsertLine(4, 2)}\n${upsertLine(3, 2)}\n${upsertLine(6, 1)}\n${upsertLine(6, 1)}`,
		],
		delta: [
			`${upsertLine(1, 2)}\nD\t[4]\n`,
			`${upsertLine(1, 3)}\n${upsertLine(5, 2)}\n`,
		],
	}
	expect(replayChecksum(fixture.base, fixture.delta)).toEqual(expected)
	const now = new Date(`${tipDay}T07:05:00.000Z`)
	let clock = now.getTime()
	const appDb = createProgressDb()
	const env = drillEnv(appDb)
	const { client, readParts } = await createProceduralS3(fixture)
	const readSource = async () =>
		(await readD1PacedRestoreDrillSources(appDb, tipDay))[0]
	const run = () =>
		runD1PacedRestoreDrillTick({
			env,
			now,
			s3: client,
			day: tipDay,
			budgetBytes: 1,
			budgetRows: 1,
			clock: () => clock,
		})

	expect(await run()).toMatchObject({ complete: false })
	expect(await readSource()).toMatchObject({
		activePhase: null,
		interruptedCount: 0,
		tableCursor: { table, night: 0, part: 1 },
	})
	expect(await run()).toMatchObject({ complete: false })
	expect(await run()).toMatchObject({ complete: false })
	expect(await readSource()).toMatchObject({
		activePhase: null,
		interruptedCount: 0,
		tableCursor: { table, night: 1, part: 1, tail: upsertLine(3, 1) },
	})

	const batch = appDb.batch.bind(appDb)
	const interrupt = vi
		.spyOn(appDb, 'batch')
		.mockImplementation(async (statements) => {
			if (
				statements.some(
					(statement) =>
						'query' in statement &&
						String(statement.query).includes(
							'INSERT INTO dr_paced_restore_drill_keys',
						),
				)
			) {
				throw new Error('interrupted before part checkpoint')
			}
			return batch(statements)
		})
	await expect(run()).rejects.toThrow('interrupted before part checkpoint')
	interrupt.mockRestore()
	const leaseUntil = clock + 6 * 60_000
	await appDb
		.prepare(
			`UPDATE dr_paced_restore_drill_runs SET lease_token = ?, lease_until = ? WHERE day = ?`,
		)
		.bind('killed-tick', leaseUntil, tipDay)
		.run()
	expect(await readSource()).toMatchObject({
		activePhase: 'base',
		tableCursor: { table, part: 1 },
	})
	expect(await run()).toMatchObject({ skipped: true, reason: 'lease-held' })
	expect(consoleError).not.toHaveBeenCalled()
	clock = leaseUntil + 1
	expect(await run()).toMatchObject({ complete: false })
	expect(consoleError).toHaveBeenCalledWith(
		'dr_d1_paced_restore_drill_interrupted',
		expect.objectContaining({ table, phase: 'base' }),
	)
	expect(await readSource()).toMatchObject({
		activePhase: null,
		interruptedCount: 1,
		tableCursor: { table, night: 2, part: 0 },
	})
	expect(await scratchCount(appDb)).toBe(5)
	expect(await run()).toMatchObject({ complete: false })
	expect(await run()).toMatchObject({ complete: false })
	expect(await run()).toMatchObject({ complete: false })
	expect(await readSource()).toMatchObject({
		activePhase: null,
		tableCursor: {
			sum: expected.checksum.replace(/^0+/, ''),
			count: expected.count,
		},
	})
	const resumed = await run()
	expect(resumed).toMatchObject({ complete: true, sourcesOk: 1 })
	expect(readParts).toEqual([
		{ day: tipDay, part: 0 },
		{ day: tipDay, part: 1 },
		{ day: baseDay, part: 0 },
		{ day: baseDay, part: 1 },
		{ day: baseDay, part: 1 },
		{ day: baseDay, part: 0 },
		{ day: baseDay, part: 1 },
	])
	expect(await scratchCount(appDb)).toBe(0)
	const single = await runD1PacedRestoreDrillTick({
		env: drillEnv(createProgressDb()),
		now,
		s3: client,
		day: tipDay,
	})
	expect(resumed).toEqual(single)
	expect(resumed.sources[0]?.tables[0]).toMatchObject({
		manifestCount: expected.count,
		restoredCount: expected.count,
		ok: true,
	})
})

test.each(['artifact error', 'deadline', 'repeated interruption'] as const)(
	'cleans terminal scratch in bounded pages after %s',
	async (failure) => {
		consoleError.mockImplementation(() => {})
		const appDb = createProgressDb()
		const base = [`${upsertLine(1, 1)}\n`]
		const delta = [
			Array.from({ length: 2_001 }, (_, i) => upsertLine(i + 1, 2)).join('\n') +
				'\n',
		]
		const { client } = await createProceduralS3({
			base,
			delta,
			expected: replayChecksum(base, delta),
		})
		const early = new Date(`${tipDay}T07:05:00.000Z`)
		const scheduled = new Date('2026-11-01T08:50:00.000Z')
		const run = (deadline = false) =>
			runD1PacedRestoreDrillTick({
				env: drillEnv(appDb),
				now: deadline ? scheduled : early,
				day: deadline ? undefined : tipDay,
				s3: client,
				budgetRows: 1,
			})
		expect(await run()).toMatchObject({ complete: false })
		expect(await scratchCount(appDb)).toBe(2_001)
		if (failure === 'artifact error') {
			await client.put(
				pacedD1SealedDataPartKey(
					pacedD1RetentionTierForDay(baseDay),
					sourceId,
					baseDay,
					table,
					0,
				),
				'corrupt',
			)
		} else if (failure === 'repeated interruption') {
			await appDb
				.prepare(
					`UPDATE dr_paced_restore_drill_sources
				SET active_table = ?, active_phase = 'base', last_interrupted_table = ?, interrupted_count = 1
				WHERE day = ?`,
				)
				.bind(table, table, tipDay)
				.run()
		}
		await expect(run(failure === 'deadline')).rejects.toThrow(
			'paced D1 restore drill failed',
		)
		expect(await scratchCount(appDb)).toBe(1)
		expect(await run()).toMatchObject({
			skipped: true,
			reason: 'already-finished',
		})
		expect(await scratchCount(appDb)).toBe(0)
	},
)

test('reaps abandoned scratch only after the old lease expires', async () => {
	const appDb = createProgressDb()
	const base = [`${upsertLine(1, 1)}\n`]
	const delta = [`${upsertLine(1, 2)}\n`]
	const { client } = await createProceduralS3({
		base,
		delta,
		expected: replayChecksum(base, delta),
	})
	const now = new Date(`${tipDay}T07:05:00.000Z`)
	let clock = now.getTime()
	const run = (day: string) =>
		runD1PacedRestoreDrillTick({
			env: drillEnv(appDb),
			now,
			day,
			s3: client,
			budgetRows: 1,
			clock: () => clock,
		})
	expect(await run(tipDay)).toMatchObject({ complete: false })
	expect(await scratchCount(appDb)).toBe(1)
	clock = new Date('2026-11-08T07:05:00.000Z').getTime()
	const leaseUntil = clock + 60_000
	await appDb
		.prepare(
			'UPDATE dr_paced_restore_drill_runs SET lease_token = ?, lease_until = ? WHERE day = ?',
		)
		.bind('old-tick', leaseUntil, tipDay)
		.run()
	const nextDay = '2026-11-07'
	await expect(run(nextDay)).rejects.toThrow('paced D1 restore drill failed')
	expect(await scratchCount(appDb)).toBe(1)
	clock = leaseUntil + 1
	expect(await run(nextDay)).toMatchObject({
		skipped: true,
		reason: 'already-finished',
	})
	expect(await scratchCount(appDb)).toBe(0)
	expect(
		(await readD1PacedRestoreDrillSources(appDb, tipDay))[0],
	).toMatchObject({
		status: 'failed',
		error: 'deadline-exceeded',
		tableCursor: null,
	})
	expect(await run(tipDay)).toMatchObject({
		skipped: true,
		reason: 'already-finished',
	})
})

test('skips delta key matches outside the delta key range and checkpoints clean parts periodically', async () => {
	const queries: Array<string> = []
	const appDb = createProgressDb(queries)
	const baseParts = 8
	const base = Array.from(
		{ length: baseParts },
		(_, part) => basePartText(part) + (part === baseParts - 1 ? '\n' : ''),
	)
	// Deltas only touch keys in the final base part (21,001..24,000) plus new tail keys.
	const delta = [
		`${upsertLine(22_500, 2)}\nD\t[23000]\n`,
		`${upsertLine(24_001, 2)}\n${upsertLine(24_500, 2)}\n`,
	]
	const expected = replayChecksum(base, delta)
	const { client } = await createProceduralS3({ base, delta, expected })
	const now = new Date(`${tipDay}T07:05:00.000Z`)
	let clock = now.getTime()
	const timedClient: DrBackupS3Client = {
		...client,
		async getBytes(key) {
			// Advance 10s per base data part so an 8-part scan crosses 30s checkpoints.
			if (key.includes(`/${baseDay}/`) && key.includes('/data/')) {
				clock += 10_000
			}
			return client.getBytes(key)
		},
	}

	// Yield after delta part 0 so deltaMinKey/deltaMaxKey resume across ticks.
	expect(
		await runD1PacedRestoreDrillTick({
			env: drillEnv(appDb),
			now,
			s3: timedClient,
			day: tipDay,
			budgetRows: 1,
			clock: () => clock,
		}),
	).toMatchObject({ complete: false })

	queries.length = 0
	const result = await runD1PacedRestoreDrillTick({
		env: drillEnv(appDb),
		now,
		s3: timedClient,
		day: tipDay,
		clock: () => clock,
	})
	expect(result).toMatchObject({ complete: true, sourcesOk: 1 })
	expect(result.sources[0]?.tables[0]).toMatchObject({
		table,
		manifestCount: expected.count,
		restoredCount: expected.count,
		ok: true,
	})

	const matchQueries = queries.filter((query) =>
		query.includes('SELECT k.key FROM json_each'),
	)
	// Only the single base part overlapping [22_500, 24_500] queries D1 (3_000 rows -> 2 batches).
	expect(matchQueries.length).toBeGreaterThan(0)
	expect(matchQueries.length).toBeLessThanOrEqual(2)

	const cursorCheckpoints = queries.filter((query) =>
		query.includes('SET table_cursor = ?'),
	)
	// 1 delta part write + periodic 30s checkpoints during the 80s base scan + 1 checksum drain;
	// strictly fewer than checkpointing all 8 base parts + delta + checksum (10+).
	expect(cursorCheckpoints.length).toBeGreaterThanOrEqual(4)
	expect(cursorCheckpoints.length).toBeLessThan(8)
})

test('falls back to full delta matching when resuming a legacy mid-delta cursor without bounds', async () => {
	const appDb = createProgressDb()
	const base = [`${upsertLine(1, 1)}\n${upsertLine(100, 1)}\n`]
	const delta = [`D\t[1]\n`, `${upsertLine(100, 2)}\n`]
	const expected = replayChecksum(base, delta)
	const { client } = await createProceduralS3({ base, delta, expected })
	const now = new Date(`${tipDay}T07:05:00.000Z`)

	// Process delta part 0 (key 1), then strip deltaMinKey/deltaMaxKey to simulate
	// a pre-upgrade cursor saved mid-delta before deploying range tracking.
	expect(
		await runD1PacedRestoreDrillTick({
			env: drillEnv(appDb),
			now,
			s3: client,
			day: tipDay,
			budgetRows: 1,
		}),
	).toMatchObject({ complete: false })

	const row = (await readD1PacedRestoreDrillSources(appDb, tipDay))[0]!
	const legacyCursor = { ...row.tableCursor! }
	delete legacyCursor.deltaMinKey
	delete legacyCursor.deltaMaxKey
	await appDb
		.prepare(
			`UPDATE dr_paced_restore_drill_sources SET table_cursor = ? WHERE day = ?`,
		)
		.bind(JSON.stringify(legacyCursor), tipDay)
		.run()

	const resumed = await runD1PacedRestoreDrillTick({
		env: drillEnv(appDb),
		now,
		s3: client,
		day: tipDay,
	})
	expect(resumed).toMatchObject({ complete: true, sourcesOk: 1 })
	expect(resumed.sources[0]?.tables[0]).toMatchObject({
		table,
		manifestCount: expected.count,
		restoredCount: expected.count,
		ok: true,
	})
})
