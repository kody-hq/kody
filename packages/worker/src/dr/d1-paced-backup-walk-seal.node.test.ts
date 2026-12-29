import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import {
	pacedD1RetentionTierForDay,
	pacedD1SealedManifestKey,
	pacedD1SealedIndexKey,
	pacedD1SealedDataPartKey,
	pacedD1SealedIndexPartKey,
	pacedD1StagingDataKey,
	pacedD1StagingDataPartKey,
	pacedD1StagingIndexPartKey,
	pacedD1StagingProgressKey,
	pacedD1StagingManifestKey,
	parsePacedD1NightManifest,
	parsePacedD1ProgressCursor,
} from '@kody-internal/shared/backup-d1-paced.ts'
import {
	loadVerifiedPacedD1NightChain,
	streamSealedPacedD1TableLines,
} from '@kody-internal/shared/backup-d1-paced-read.ts'
import {
	pacedD1TargetPageSql,
	planPacedD1Restore,
	runPacedD1RestoreUnit,
	scanPacedD1TargetPage,
	type PacedD1TargetScan,
} from '@kody-internal/shared/backup-d1-paced-materialize.ts'
import {
	createMemoryPacedD1TableWriter,
	discoverPacedD1Schema,
	walkPacedD1Table,
} from '@kody-internal/shared/backup-d1-paced-walker.ts'
import {
	d1PacedBackupRunTimeBudgetMs,
	d1PacedBackupTickByteBudget,
	runD1PacedBackupTick,
	runD1PacedBackupWatchdogTick,
} from '#worker/dr/d1-paced-backup.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { consoleInfo, consoleWarn } from '#worker/test-support/console-spies.ts'
import { readSealedPacedNight } from '../../../backup-control-plane/seal-full-backup.ts'
import {
	appId,
	auditId,
	jobsId,
	day,
	at,
	fastWalker,
	createMemoryS3,
	createEnv,
	createAppD1,
	sourcesJson,
	seedNarrowItems,
	runNightToSeal,
} from './d1-paced-backup.test-support.ts'

const sunday = '2026-10-25'

test('a byte-capped rowid table with an empty name resumes from its digest cursor', async () => {
	const { client } = createMemoryS3()
	using sqlite = seedNarrowItems(12)
	sqlite.exec('ALTER TABLE items RENAME TO ""')
	const tick = {
		env: createEnv({ APP_DB: createAppD1(sqlite) }),
		s3: client,
		partMaxBytes: 80,
		tickByteBudget: 300,
		walkerOpts: { ...fastWalker, minPage: 1, maxPage: 1 },
	}
	const key = pacedD1StagingProgressKey(day, 'kody')
	await expect(
		runD1PacedBackupTick({ ...tick, now: at('01:00') }),
	).resolves.toMatchObject({ nightsSealed: 0 })
	const first = JSON.parse((await client.getText(key))!.text)
	expect(first).toMatchObject({ currentTable: '' })
	expect(first.partDigests).toHaveLength(first.partCount)
	await expect(
		runD1PacedBackupTick({ ...tick, now: at('01:05') }),
	).resolves.toMatchObject({ nightsSealed: 0 })
	const second = JSON.parse((await client.getText(key))!.text)
	expect(second.lastRowid).toBeGreaterThan(first.lastRowid)
	expect(second.partDigests.slice(0, first.partCount)).toEqual(
		first.partDigests,
	)
})

test('legacy mid-table checkpoint backfills only its existing part digests', async () => {
	const { client, objects } = createMemoryS3()
	using sqlite = seedNarrowItems(12)
	const env = createEnv({ APP_DB: createAppD1(sqlite) })
	const tick = {
		env,
		s3: client,
		partMaxBytes: 80,
		walkerOpts: { ...fastWalker, minPage: 1, maxPage: 1 },
	}
	await expect(
		runD1PacedBackupTick({
			...tick,
			now: at('01:00'),
			tickByteBudget: 300,
		}),
	).resolves.toMatchObject({ nightsSealed: 0 })
	const key = pacedD1StagingProgressKey(day, 'kody')
	const checkpoint = JSON.parse((await client.getText(key))!.text)
	expect(checkpoint.partCount).toBeGreaterThan(1)
	expect(checkpoint.partDigests).toHaveLength(checkpoint.partCount)
	delete checkpoint.partDigests
	await client.put(key, JSON.stringify(checkpoint))

	const beforePointer: Array<string> = []
	const pointer = pacedD1StagingDataKey(day, 'kody', 'items')
	const getBytes = client.getBytes.bind(client)
	let slow = true
	client.getBytes = async (key) => {
		if (!objects.has(pointer) && key.includes('.parts/')) {
			beforePointer.push(key)
			if (slow) vi.setSystemTime(Date.now() + 65_000)
		}
		return getBytes(key)
	}
	const onPage = vi.fn()
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		vi.setSystemTime(at('01:05'))
		await expect(
			runD1PacedBackupTick({
				...tick,
				now: at('01:05'),
				walkerOpts: { ...tick.walkerOpts, onPage },
			}),
		).resolves.toMatchObject({
			nightsSealed: 0,
			walkProgress: [{ rowsRead: 0, yieldReason: 'walk-wall-budget' }],
		})
		expect(onPage).not.toHaveBeenCalled()
		const partial = JSON.parse((await client.getText(key))!.text)
		expect(partial.partDigests).toHaveLength(1)
		expect(partial.lastRowid).toBe(checkpoint.lastRowid)
		expect(objects.has(pointer)).toBe(false)
	} finally {
		vi.useRealTimers()
	}
	slow = false
	await expect(
		runD1PacedBackupTick({
			...tick,
			now: at('01:10'),
		}),
	).resolves.toMatchObject({ nightsSealed: 1 })
	expect(beforePointer).toEqual(
		Array.from({ length: checkpoint.partCount }, (_, i) => [
			pacedD1StagingDataPartKey(day, 'kody', 'items', i),
			pacedD1StagingIndexPartKey(day, 'kody', 'items', i),
		]).flat(),
	)
	const manifest = parsePacedD1NightManifest(
		JSON.parse(
			(await client.getText(
				pacedD1SealedManifestKey(pacedD1RetentionTierForDay(day), appId, day),
			))!.text,
		),
	)
	expect(manifest.tables.items?.count).toBe(12)
})

test('a staged data part changed after checkpointing cannot publish sealed tips', async () => {
	const { client, objects } = createMemoryS3()
	using sqlite = seedNarrowItems(12)
	const tick = {
		env: createEnv({ APP_DB: createAppD1(sqlite) }),
		s3: client,
		partMaxBytes: 80,
		walkerOpts: { ...fastWalker, minPage: 1, maxPage: 1 },
	}
	await expect(
		runD1PacedBackupTick({
			...tick,
			now: at('01:00'),
			tickByteBudget: 300,
		}),
	).resolves.toMatchObject({ nightsSealed: 0 })
	await client.put(
		pacedD1StagingDataPartKey(day, 'kody', 'items', 0),
		'changed',
	)
	await expect(
		runD1PacedBackupTick({
			...tick,
			now: at('01:05'),
		}),
	).rejects.toThrow(/seal verify failed.*sha256/)
	const tier = pacedD1RetentionTierForDay(day)
	expect(objects.has(pacedD1SealedIndexKey(tier, appId, day, 'items'))).toBe(
		false,
	)
	expect(objects.has(pacedD1SealedManifestKey(tier, appId, day))).toBe(false)
})

test('a 300 MiB delta and busy audit source seal in the remaining window at five-minute cadence', async () => {
	const { client, objects } = createMemoryS3()
	using app = seedNarrowItems(1)
	using audit = seedNarrowItems(1)
	audit.exec('ALTER TABLE items RENAME TO audit_events')
	const appDb = createAppD1(app)
	const auditDb = createD1FromSqlite(audit)
	const env = createEnv({
		APP_DB: appDb,
		AUDIT_DB: auditDb,
		DR_D1_PACED_SOURCES: sourcesJson([
			{ binding: 'APP_DB', name: 'kody', id: appId },
			{ binding: 'AUDIT_DB', name: 'kody-audit', id: auditId },
		]),
	})
	const baseDay = '2026-12-13'
	const replayDay = '2026-12-15'
	const options = {
		env,
		s3: client,
		walkerOpts: { ...fastWalker, minPage: 50, maxPage: 50 },
	}
	await expect(
		runD1PacedBackupTick({
			...options,
			now: new Date(`${baseDay}T01:00:00Z`),
		}),
	).resolves.toMatchObject({ nightsSealed: 2 })
	await expect(
		runD1PacedBackupTick({
			...options,
			now: new Date('2026-12-14T01:00:00Z'),
		}),
	).resolves.toMatchObject({ nightsSealed: 2 })
	app.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 16384)
		INSERT INTO items SELECT 'new-' || i, 'b' FROM n`)
	audit.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 549)
		INSERT INTO audit_events SELECT 'new-' || i, 'b' FROM n`)
	const prepare = appDb.prepare.bind(appDb)
	vi.spyOn(appDb, 'prepare').mockImplementation((sql) =>
		prepare(
			sql.includes('FROM "items"') && sql.includes('ORDER BY rowid')
				? sql.replace(
						'"body"',
						`CASE WHEN rowid > 1 THEN printf('%.*c', 19200, 'x') ELSE "body" END AS "body"`,
					)
				: sql,
		),
	)
	const tier = pacedD1RetentionTierForDay(replayDay)
	const appManifest = pacedD1SealedManifestKey(tier, appId, replayDay)
	const auditManifest = pacedD1SealedManifestKey(tier, auditId, replayDay)
	const getBytes = client.getBytes.bind(client)
	const pointer = pacedD1StagingDataKey(replayDay, 'kody', 'items')
	client.getBytes = async (key) => {
		if (
			key.includes(`staging/${replayDay}/d1-paced/kody/`) &&
			key.includes('.parts/')
		) {
			expect(objects.has(pointer)).toBe(true)
			vi.setSystemTime(
				Date.now() + (key.startsWith(pointer + '.parts/') ? 3_500 : 100),
			)
		}
		return getBytes(key)
	}
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const auditTurns: Array<number> = []
		let bytes = 0
		let bonusByteTurns = 0
		let bonusSealTurns = 0
		let finishes = 0
		const start = Date.parse(`${replayDay}T04:40:00Z`)
		const deadline = Date.parse(`${replayDay}T06:10:00Z`)
		for (
			let scheduled = start;
			scheduled <= deadline;
			scheduled += 5 * 60_000
		) {
			vi.setSystemTime(scheduled)
			consoleInfo.mockClear()
			const result = await runD1PacedBackupTick({
				...options,
				now: new Date(scheduled),
				walkerOpts: {
					...options.walkerOpts,
					budgetMs: d1PacedBackupRunTimeBudgetMs,
					onPage({ table, phase, rows }) {
						if (table === 'audit_events' && phase === 'page' && rows === 50)
							vi.setSystemTime(Date.now() + 23_000)
					},
				},
			})
			if (result.walkProgress.some(({ binding }) => binding === 'AUDIT_DB'))
				auditTurns.push(scheduled)
			for (const [event, payload] of consoleInfo.mock.calls) {
				if (event !== 'dr_d1_paced_backup_table_tick') continue
				const summary = JSON.parse(String(payload))
				if (summary.binding !== 'APP_DB' || summary.table !== 'items') continue
				bytes += summary.bytesStaged
				if (summary.bonusTurn && summary.yieldReason === 'byte-budget') {
					bonusByteTurns++
					expect(summary).toMatchObject({
						initialPageSize: 50,
						finalPageSize: 50,
						nextPageSize: 50,
					})
					expect(summary.rowsRead).toBe(summary.pages * 50)
					expect(summary.partsStaged).toBeGreaterThan(0)
				}
				if (summary.bonusTurn && summary.copyPartsMs > 0) bonusSealTurns++
			}
			if (objects.has(appManifest) && objects.has(auditManifest)) {
				finishes = Date.now()
				break
			}
		}
		expect(finishes).toBeGreaterThan(start)
		expect(finishes).toBeLessThanOrEqual(deadline)
		expect(bytes).toBeGreaterThanOrEqual(300 * 1024 ** 2)
		expect(bytes).toBeLessThan(302 * 1024 ** 2)
		expect(bonusByteTurns).toBeGreaterThan(0)
		expect(bonusSealTurns).toBeGreaterThan(0)
		expect(auditTurns.length).toBeGreaterThan(4)
		expect(
			Math.max(
				...auditTurns.map((turn, i) => turn - (auditTurns[i - 1] ?? start)),
			),
		).toBeLessThanOrEqual(15 * 60_000)
		const manifest = parsePacedD1NightManifest(
			JSON.parse((await client.getText(appManifest))!.text),
		)
		expect(manifest.tables.items).toMatchObject({
			mode: 'delta',
			count: 16385,
			upserts: 16384,
		})
	} finally {
		vi.useRealTimers()
	}
}, 60_000)

test('resumes a composite key after D1 overload and restores full plus delta', async () => {
	consoleWarn.mockImplementation(() => {})
	const { client } = createMemoryS3()
	using sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE entries (
			tenant TEXT, id INTEGER, payload TEXT, PRIMARY KEY (tenant, id)
		) WITHOUT ROWID;
		INSERT INTO entries VALUES ('a', 1, 'delete'), ('a', 2, 'old'), ('b', 1, 'keep');
	`)
	const db = createAppD1(sqlite)
	const prepare = db.prepare.bind(db)
	let fail = true
	let deterministic = false
	const pageSizes: Array<unknown> = []
	vi.spyOn(db, 'prepare').mockImplementation((sql) => {
		const statement = prepare(sql)
		if (!sql.includes('FROM "entries"')) return statement
		const bind = statement.bind.bind(statement)
		return Object.assign(statement, {
			bind(...params: Array<unknown>) {
				pageSizes.push(params.at(-1))
				if (deterministic) throw new Error('D1_ERROR: no such column: test')
				if (fail && pageSizes.length === 2)
					throw new Error(
						'D1_ERROR: D1 DB is overloaded. Requests queued for too long.',
					)
				return bind(...params)
			},
		})
	})
	const env = createEnv({ APP_DB: db })
	const tick = {
		env,
		day: sunday,
		now: new Date(`${sunday}T01:10:00Z`),
		s3: client,
		walkerOpts: { ...fastWalker, minPage: 2, maxPage: 2 },
	}
	await expect(runD1PacedBackupTick(tick)).resolves.toMatchObject({
		nightsSealed: 0,
		walkProgress: [
			{
				binding: 'APP_DB',
				currentTable: 'entries',
				rowsRead: 2,
				yieldReason: 'd1-backoff',
			},
		],
	})
	const progress = await client.getText(
		pacedD1StagingProgressKey(sunday, 'kody'),
	)
	expect(parsePacedD1ProgressCursor(JSON.parse(progress!.text))).toMatchObject({
		schemaVersion: 2,
		currentTable: 'entries',
		lastRowid: null,
		lastKey: ['a', 2],
		partialCount: 2,
		pageSize: 1,
	})
	expect(pageSizes).toEqual([2, 2])
	expect(consoleWarn).toHaveBeenCalledWith('dr_d1_paced_walk_deferred', {
		binding: 'APP_DB',
		table: 'entries',
		pageSize: 2,
		errorMessage:
			'D1_ERROR: D1 DB is overloaded. Requests queued for too long.',
	})
	fail = false
	deterministic = true
	await expect(runD1PacedBackupTick(tick)).rejects.toThrow(
		'paced D1 walk failed: source=APP_DB table=entries pageSize=1: D1_ERROR: no such column: test',
	)
	expect(
		await client.getText(pacedD1StagingManifestKey(sunday, 'kody')),
	).toBeNull()
	deterministic = false
	await runNightToSeal({ env, client, day: sunday })
	expect(pageSizes.slice(2, 4)).toEqual([1, 1])

	sqlite.exec(`
		DELETE FROM entries WHERE tenant = 'a' AND id = 1;
		UPDATE entries SET payload = 'updated' WHERE tenant = 'a' AND id = 2;
		INSERT INTO entries VALUES ('b', 2, 'insert');
	`)
	const monday = '2026-10-26'
	await runNightToSeal({ env, client, day: monday })
	const source = { name: 'kody', id: appId }
	const chain = await loadVerifiedPacedD1NightChain({
		reader: client,
		source,
		day: monday,
	})
	expect(
		chain.map(({ manifest }) => [
			manifest.schemaVersion,
			manifest.tables.entries!.mode,
		]),
	).toEqual([
		[2, 'full'],
		[2, 'delta'],
	])
	const tip = chain[1]!.manifest.tables.entries!
	expect(tip).toMatchObject({ pk: ['tenant', 'id'], upserts: 2, deletes: 1 })
	expect(() =>
		parsePacedD1NightManifest({ ...chain[1]!.manifest, schemaVersion: 1 }),
	).toThrow('invalid versioned shape')
	expect(() =>
		parsePacedD1NightManifest({
			...chain[1]!.manifest,
			tables: { entries: { ...tip, pk: ['tenant'] } },
		}),
	).toThrow('invalid versioned shape')

	using target = new DatabaseSync(':memory:')
	const units = await planPacedD1Restore({
		reader: client,
		source,
		chain,
		partsPerUnit: 1,
	})
	for (const unit of units) {
		await runPacedD1RestoreUnit({
			reader: client,
			source,
			chain,
			unit,
			maxChunkBytes: 50_000,
			importChunk: async (sql) => {
				target.exec(sql)
			},
		})
	}
	expect(
		target.prepare('SELECT * FROM entries ORDER BY tenant, id').all(),
	).toEqual([
		{ tenant: 'a', id: 2, payload: 'updated' },
		{ tenant: 'b', id: 1, payload: 'keep' },
		{ tenant: 'b', id: 2, payload: 'insert' },
	])
	let scan: PacedD1TargetScan = {
		count: 0,
		checksum: '0'.repeat(16),
		done: false,
		lastRowid: null,
	}
	for (let page = 0; page < 4 && !scan.done; page += 1) {
		const rows = target
			.prepare(
				pacedD1TargetPageSql({
					table: 'entries',
					cols: tip.cols,
					afterRowid: null,
					afterKey: scan.lastKey,
					primaryKey: tip.pk,
					limit: 1,
				}),
			)
			.all()
		scan = await scanPacedD1TargetPage({
			cols: tip.cols,
			primaryKey: tip.pk,
			scan,
			rows,
			limit: 1,
		})
	}
	expect(scan).toMatchObject({
		done: true,
		count: tip.count,
		checksum: tip.checksum,
	})
})

test('a changed primary key restarts a partial table, including a quoted whitespace name', async () => {
	const { client } = createMemoryS3()
	using sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE " " (a INTEGER, b INTEGER, PRIMARY KEY(a, b)) WITHOUT ROWID;
		INSERT INTO " " VALUES (1, 2), (2, 1);
	`)
	const env = createEnv({ APP_DB: createAppD1(sqlite) })
	await runD1PacedBackupTick({
		env,
		s3: client,
		now: new Date(`${sunday}T01:10:00Z`),
		walkerOpts: { ...fastWalker, minPage: 1, maxPage: 1, budgetMs: 0 },
	})
	const progress = await client.getText(
		pacedD1StagingProgressKey(sunday, 'kody'),
	)
	expect(parsePacedD1ProgressCursor(JSON.parse(progress!.text))).toMatchObject({
		currentTable: ' ',
		currentTableSchemaHash: expect.stringMatching(/^[0-9a-f]{64}$/),
		lastKey: [1, 2],
		partCount: 1,
	})
	sqlite.exec(`
		ALTER TABLE " " RENAME TO entries_old;
		CREATE TABLE " " (a INTEGER, b INTEGER, PRIMARY KEY(b, a)) WITHOUT ROWID;
		INSERT INTO " " SELECT a, b FROM entries_old;
		DROP TABLE entries_old;
	`)
	await runNightToSeal({ env, client, day: sunday })
	const source = { name: 'kody', id: appId }
	const [base] = await loadVerifiedPacedD1NightChain({
		reader: client,
		source,
		day: sunday,
	})
	const tableManifest = base!.manifest.tables[' ']!
	expect(tableManifest).toMatchObject({ pk: ['b', 'a'], count: 2 })
	const lines: Array<string> = []
	await streamSealedPacedD1TableLines({
		reader: client,
		source,
		day: sunday,
		table: ' ',
		tableManifest,
		onLine: (line) => {
			lines.push(line)
		},
	})
	expect(lines.map((line) => line.split('\t').at(-1))).toEqual([
		'[2,1]',
		'[1,2]',
	])
})

test('the paced walker rejects keys that exceed the D1 continuation binding limit', async () => {
	using sqlite = new DatabaseSync(':memory:')
	const cols = Array.from({ length: 100 }, (_, i) => `c${i}`)
	sqlite.exec(
		`CREATE TABLE wide (${cols.join(', ')}, PRIMARY KEY (${cols.join(', ')})) WITHOUT ROWID`,
	)
	await expect(
		discoverPacedD1Schema(createD1FromSqlite(sqlite)),
	).rejects.toThrow('paced D1 cannot page primary key for table "wide"')
})

test('the paced walker can query every included APP_DB migration table', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const { tables } = await discoverPacedD1Schema(db)
	expect(tables.length).toBeGreaterThan(0)
	for (const table of tables) {
		const result = await walkPacedD1Table({
			db,
			table,
			mode: 'full',
			prev: null,
			writer: createMemoryPacedD1TableWriter(),
			opts: fastWalker,
		})
		expect({ table: table.name, done: result.done }).toEqual({
			table: table.name,
			done: true,
		})
	}
})

/**
 * Replays a Sunday on the 5 minute cron from 00:00 to the 07:00 DR health
 * check, charging simulated D1 time per page. A tick still running at a cron
 * mark holds the lane, so that mark does no work. Returns UTC HH:MM seal times.
 */
async function replaySundayToHealthCheck(input: {
	rowsPerSource: number
	pageMs: number
	budgets?: { timeBudgetMs: number; tickByteBudget: number }
	nextDay?: boolean
}) {
	const { client } = createMemoryS3()
	const sources = [
		{ binding: 'APP_DB', name: 'kody', id: appId },
		{ binding: 'AUDIT_DB', name: 'kody-audit', id: auditId },
		{ binding: 'JOBS_DB', name: 'kody-jobs', id: jobsId },
	]
	const env = createEnv({
		DR_D1_PACED_SOURCES: sourcesJson(sources),
		APP_DB: createAppD1(seedNarrowItems(input.rowsPerSource)),
		AUDIT_DB: createD1FromSqlite(seedNarrowItems(input.rowsPerSource)),
		JOBS_DB: createD1FromSqlite(seedNarrowItems(input.rowsPerSource)),
	})
	const tier = pacedD1RetentionTierForDay(sunday)
	const healthCheckMs = Date.parse(`${sunday}T07:00:00.000Z`)
	const sealedAt = new Map<string, string>()
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		let mark = Date.parse(`${sunday}T00:00:00.000Z`)
		vi.setSystemTime(mark)
		for (; mark < healthCheckMs; mark += 5 * 60_000) {
			if (sealedAt.size === sources.length) break
			if (Date.now() > mark) continue
			vi.setSystemTime(mark)
			await runD1PacedBackupTick({
				env,
				now: new Date(mark),
				s3: client,
				...input.budgets,
				walkerOpts: {
					minPage: 20,
					maxPage: 20,
					minGapMs: 0,
					sleep: async () => {},
					onPage: () => {
						vi.setSystemTime(Date.now() + input.pageMs)
					},
				},
			})
			for (const source of sources) {
				if (sealedAt.has(source.name)) continue
				const sealed = await client.head(
					pacedD1SealedManifestKey(tier, source.id, sunday),
				)
				if (sealed.exists) {
					sealedAt.set(source.name, new Date().toISOString().slice(11, 16))
				}
			}
		}
		if (input.nextDay) {
			const monday = '2026-10-26'
			expect(sealedAt.size).toBe(sources.length)
			sealedAt.clear()
			for (
				let mark = Date.parse(`${monday}T00:00:00Z`);
				mark < Date.parse(`${monday}T06:30:00Z`);
				mark += 5 * 60_000
			) {
				if (Date.now() > mark) continue
				vi.setSystemTime(mark)
				await runD1PacedBackupTick({
					env,
					now: new Date(mark),
					s3: client,
					walkerOpts: {
						...fastWalker,
						onPage: () => {
							vi.setSystemTime(Date.now() + 1_000)
						},
					},
				})
				for (const source of sources) {
					const raw = await client.getText(
						pacedD1SealedManifestKey('daily', source.id, monday),
					)
					if (!raw || sealedAt.has(source.name)) continue
					expect(
						parsePacedD1NightManifest(JSON.parse(raw.text)).tables.items?.mode,
					).toBe('delta')
					sealedAt.set(source.name, new Date().toISOString().slice(11, 16))
				}
				if (sealedAt.size === sources.length) break
			}
		}
	} finally {
		vi.useRealTimers()
	}
	return sealedAt
}

test('a Sunday base too big for 45s ticks still seals all three sources before the 07:00 health check', async () => {
	// 1,800 pages at 3s each is 90 tick-minutes, more than the ~63 that 45s
	// ticks every 5 minutes fit before 07:00 (the 2026-11-22 overrun shape).
	const night = { rowsPerSource: 12_000, pageMs: 3_000 }
	const weekdaySized = await replaySundayToHealthCheck({
		...night,
		budgets: {
			timeBudgetMs: d1PacedBackupRunTimeBudgetMs,
			tickByteBudget: d1PacedBackupTickByteBudget,
		},
	})
	expect(weekdaySized.size).toBeLessThan(3)

	const sealedAt = await replaySundayToHealthCheck(night)
	expect([...sealedAt.keys()].sort()).toEqual([
		'kody',
		'kody-audit',
		'kody-jobs',
	])
	// Headroom: done before 04:00, three hours ahead of the health check.
	for (const time of sealedAt.values()) expect(time < '04:00').toBe(true)
}, 60_000)

test('Sunday full base and Monday deltas seal all sources at five-minute cadence', async () => {
	const sealedAt = await replaySundayToHealthCheck({
		rowsPerSource: 100,
		pageMs: 4_000,
		nextDay: true,
	})
	expect(sealedAt.size).toBe(3)
	for (const time of sealedAt.values()) expect(time < '06:30').toBe(true)
})

test('a large single-table weekday delta seals before the health check', async () => {
	const monday = '2026-10-26'
	const sources = [
		{ binding: 'APP_DB', name: 'kody', id: appId },
		{ binding: 'AUDIT_DB', name: 'kody-audit', id: auditId },
		{ binding: 'JOBS_DB', name: 'kody-jobs', id: jobsId },
	]
	async function replay(timeBudgetMs?: number) {
		const { client } = createMemoryS3()
		using app = seedNarrowItems(1)
		using audit = seedNarrowItems(1)
		using jobs = seedNarrowItems(1)
		const env = createEnv({
			DR_D1_PACED_SOURCES: sourcesJson(sources),
			APP_DB: createAppD1(app),
			AUDIT_DB: createD1FromSqlite(audit),
			JOBS_DB: createD1FromSqlite(jobs),
		})
		await runD1PacedBackupTick({
			env,
			now: new Date(`${sunday}T00:30:00Z`),
			s3: client,
			walkerOpts: fastWalker,
		})
		// Model a roughly 300 MiB delta at 1/50 of the payload size.
		app.exec(`
			WITH ids(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM ids WHERE id < 3000)
			INSERT INTO items SELECT 'new-' || id, printf('%02048d', id) FROM ids
		`)
		const sealedAt = new Map<string, number>()
		let rowsRead = 0
		let bytesStaged = 0
		let walkWallYields = 0
		vi.useFakeTimers({ toFake: ['Date'] })
		try {
			for (
				let mark = Date.parse(`${monday}T00:30:00Z`);
				mark < Date.parse(`${monday}T07:00:00Z`);
				mark += 5 * 60_000
			) {
				vi.setSystemTime(mark)
				const tick = await runD1PacedBackupTick({
					env,
					now: new Date(mark),
					s3: client,
					timeBudgetMs,
					walkerOpts: {
						...fastWalker,
						minPage: 10,
						maxPage: 10,
						onPage: ({ rows, phase }) => {
							if (phase === 'page' && rows === 10)
								vi.setSystemTime(Date.now() + 18_000)
						},
					},
				})
				const walk = tick.walkProgress.find((item) => item.binding === 'APP_DB')
				if (walk) {
					rowsRead += walk.rowsRead
					bytesStaged += walk.bytesStaged
					if (walk.yieldReason === 'walk-wall-budget') {
						expect(walk.currentTable).toBe('items')
						walkWallYields++
					}
				}
				for (const source of sources) {
					if (sealedAt.has(source.binding)) continue
					const raw = await client.getText(
						pacedD1SealedManifestKey('daily', source.id, monday),
					)
					if (!raw) continue
					expect(
						parsePacedD1NightManifest(JSON.parse(raw.text)).tables.items?.mode,
					).toBe('delta')
					sealedAt.set(source.binding, Date.now())
				}
				if (sealedAt.size === sources.length) break
			}
		} finally {
			vi.useRealTimers()
		}
		return { sealedAt, rowsRead, bytesStaged, walkWallYields }
	}

	const previous = await replay(d1PacedBackupRunTimeBudgetMs)
	expect(previous.sealedAt.has('APP_DB')).toBe(false)
	const nightly = await replay()
	expect(nightly.sealedAt.size).toBe(3)
	expect(nightly.sealedAt.get('APP_DB')).toBeLessThan(
		Date.parse(`${monday}T06:00:00Z`),
	)
	expect(nightly.rowsRead).toBe(3002)
	expect(nightly.bytesStaged).toBeGreaterThan(3000 * 2048)
	expect(nightly.walkWallYields).toBeGreaterThan(0)
}, 60_000)

test('a walk seals completed tables before publishing and resumes an interrupted table seal', async () => {
	const { client, objects } = createMemoryS3()
	const sqlite = seedNarrowItems(1)
	sqlite.exec(
		'CREATE TABLE z_notes (id INTEGER PRIMARY KEY); INSERT INTO z_notes VALUES (1)',
	)
	const env = createEnv({ APP_DB: createAppD1(sqlite) })
	const tier = pacedD1RetentionTierForDay(day)
	const manifestKey = pacedD1SealedManifestKey(tier, appId, day)
	const itemsTip = pacedD1SealedIndexKey(tier, appId, day, 'items')
	const notesDataPart = pacedD1SealedDataPartKey(tier, appId, day, 'z_notes', 0)
	const notesIndexPart = pacedD1SealedIndexPartKey(
		tier,
		appId,
		day,
		'z_notes',
		0,
	)
	const put = client.put.bind(client)
	let interrupt = true
	let interruptPublish = true
	let attemptedStaging: string | undefined
	const stagingKey = pacedD1StagingManifestKey(day, 'kody')
	client.put = async (key, body, options) => {
		if (key === notesIndexPart && interrupt) throw new Error('interrupted seal')
		if (key === stagingKey) {
			expect(options?.ifNoneMatch).toBe('*')
			if (attemptedStaging === undefined) {
				attemptedStaging = String(body)
				throw new Error('interrupted staging')
			}
			expect(body).toBe(attemptedStaging)
		}
		if (key === manifestKey && interruptPublish)
			throw new Error('interrupted publication')
		if (!interrupt && (key === itemsTip || key === notesDataPart))
			throw new Error('rewrote sealed artifact')
		return put(key, body, options)
	}
	const tick = {
		env,
		day,
		s3: client,
		now: at('12:00'),
		walkerOpts: fastWalker,
	}
	await expect(runD1PacedBackupTick(tick)).rejects.toThrow('interrupted seal')
	expect(objects.has(itemsTip)).toBe(true)
	expect(objects.has(notesDataPart)).toBe(true)
	expect(objects.has(pacedD1SealedIndexKey(tier, appId, day, 'z_notes'))).toBe(
		false,
	)
	expect(objects.has(manifestKey)).toBe(false)
	await expect(
		runD1PacedBackupWatchdogTick({ env, s3: client, now: at('06:15') }),
	).resolves.toMatchObject({
		reason: 'seal-pending',
		sealPendingSources: 1,
	})
	sqlite.exec('CREATE TABLE zz_new (id INTEGER PRIMARY KEY)')
	await expect(runD1PacedBackupTick(tick)).rejects.toThrow('interrupted seal')
	await expect(
		runD1PacedBackupWatchdogTick({ env, s3: client, now: at('06:15') }),
	).rejects.toThrow('staging missing 1')
	sqlite.exec('DROP TABLE zz_new')
	interrupt = false
	await expect(runD1PacedBackupTick(tick)).rejects.toThrow(
		'interrupted staging',
	)
	expect(objects.has(stagingKey)).toBe(false)
	sqlite.exec('CREATE TABLE late (id INTEGER PRIMARY KEY)')
	await expect(runD1PacedBackupTick(tick)).rejects.toThrow(
		'interrupted publication',
	)
	expect(objects.has(manifestKey)).toBe(false)
	interruptPublish = false
	expect(await runD1PacedBackupTick(tick)).toMatchObject({ nightsSealed: 1 })

	const source = { id: appId, name: 'kody' }
	const chain = await loadVerifiedPacedD1NightChain({
		reader: client,
		source,
		day,
	})
	const verifyTable = () =>
		streamSealedPacedD1TableLines({
			reader: client,
			source,
			day,
			table: 'z_notes',
			tableManifest: chain.at(-1)!.manifest.tables.z_notes!,
			onLine() {},
		})
	const bucket = {
		head: async (key: string) => objects.get(key) ?? null,
		get: async (key: string) => {
			const obj = objects.get(key)
			return (
				(obj && {
					text: async () => new TextDecoder().decode(obj.bytes),
					arrayBuffer: async () => obj.bytes.slice().buffer,
				}) ||
				null
			)
		},
	} as unknown as R2Bucket
	await expect(verifyTable()).resolves.toBeUndefined()
	await expect(
		readSealedPacedNight(bucket, source, day),
	).resolves.toMatchObject({ kind: 'ok' })
	objects.delete(notesDataPart)
	await expect(verifyTable()).rejects.toThrow(/missing/i)
	await expect(
		readSealedPacedNight(bucket, source, day),
	).resolves.toMatchObject({
		kind: 'ok',
	})
	objects.delete(pacedD1SealedIndexKey(tier, appId, day, 'z_notes'))
	await expect(readSealedPacedNight(bucket, source, day)).resolves.toEqual({
		kind: 'incomplete',
		reason: 'paced-d1-seal-missing',
	})
})

test('a dropped active table does not prevent sealing the remaining tables', async () => {
	const sqlite = seedNarrowItems(4)
	sqlite.exec(
		'CREATE TABLE notes (id INTEGER PRIMARY KEY); INSERT INTO notes VALUES (1)',
	)
	const env = createEnv({ APP_DB: createAppD1(sqlite) })
	const { client } = createMemoryS3()
	const tick = { env, day, s3: client, now: at('01:00') }
	await runD1PacedBackupTick({
		...tick,
		walkerOpts: {
			...fastWalker,
			minPage: 1,
			maxPage: 1,
			shouldStop: () => true,
		},
	})
	const progress = await client.getText(pacedD1StagingProgressKey(day, 'kody'))
	expect(JSON.parse(progress!.text).currentTable).toBe('items')
	sqlite.exec('DROP TABLE items')
	await expect(
		runD1PacedBackupTick({ ...tick, walkerOpts: fastWalker }),
	).resolves.toMatchObject({ nightsSealed: 1 })
	const manifest = await client.getText(
		pacedD1SealedManifestKey(pacedD1RetentionTierForDay(day), appId, day),
	)
	const night = parsePacedD1NightManifest(JSON.parse(manifest!.text))
	expect(night.tables).toHaveProperty('notes')
	expect(night.tables).not.toHaveProperty('items')
	expect(night.schemaStableDuringWalk).toBe(false)
})

test('sealing one source does not spend the next source’s walk budget', async () => {
	const { client } = createMemoryS3()
	const env = createEnv({
		DR_D1_PACED_SOURCES: sourcesJson([
			{ binding: 'APP_DB', name: 'kody', id: appId },
			{ binding: 'AUDIT_DB', name: 'kody-audit', id: auditId },
		]),
	})
	const tip = pacedD1SealedIndexKey(
		pacedD1RetentionTierForDay(day),
		appId,
		day,
		'items',
	)
	const put = client.put.bind(client)
	client.put = async (key, body, options) => {
		if (key === tip) vi.setSystemTime(Date.now() + 46_000)
		return put(key, body, options)
	}
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		vi.setSystemTime(at('01:00'))
		await expect(
			runD1PacedBackupTick({
				env,
				day,
				now: at('01:00'),
				s3: client,
				walkerOpts: fastWalker,
			}),
		).resolves.toMatchObject({ nightsSealed: 2 })
	} finally {
		vi.useRealTimers()
	}
})
