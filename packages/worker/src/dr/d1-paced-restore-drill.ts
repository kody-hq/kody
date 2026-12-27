import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import * as Sentry from '@sentry/cloudflare'
import {
	pacedD1RetentionTierForDay,
	pacedD1SealedManifestKey,
} from '@kody-internal/shared/backup-d1-paced.ts'
import {
	applyPacedRestoreDrillSentryScope,
	pacedRestoreDrillLane,
	type PacedRestoreDrillCheckpoint,
	type PacedRestoreDrillFailureKind,
} from '@kody-internal/shared/backup-d1-paced-drill-alert.ts'
import {
	comparePacedD1Key,
	pacedD1ArtifactKey,
	parsePacedD1DataLine,
	type PacedD1EncodedCell,
} from '@kody-internal/shared/backup-d1-paced-encode.ts'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import { quoteSqlIdentifier } from '@kody-internal/shared/sql-literals.ts'
import {
	createDrBackupS3Client,
	readDrBackupS3Config,
	type DrBackupS3Client,
} from '#worker/dr/backup-s3.ts'
import { guardDrBackupS3Writes } from '#worker/dr/d1-paced-backup-lease.ts'
import {
	isD1PacedRestoreDrillConfigured,
	isPastD1PacedRestoreDrillDeadline,
} from '#worker/dr/d1-paced-backup-schedule.ts'
import {
	parseD1PacedSources,
	resolvePacedD1Binding,
	type PacedD1SourceConfig,
} from '#worker/dr/d1-paced-backup-sources.ts'
import {
	loadVerifiedPacedD1NightChain,
	streamSealedPacedD1TableLines,
	type SealedPacedD1Night,
} from '@kody-internal/shared/backup-d1-paced-read.ts'
import {
	checkpointD1PacedRestoreDrillSource,
	checkpointD1PacedRestoreDrillPart,
	claimD1PacedRestoreDrillLease,
	clearD1PacedRestoreDrillSourceActive,
	D1PacedRestoreDrillLeaseLostError,
	ensureD1PacedRestoreDrillRun,
	finishD1PacedRestoreDrillRun,
	finishD1PacedRestoreDrillSource,
	pruneD1PacedRestoreDrillKeys,
	readD1PacedRestoreDrillChecksumPage,
	readD1PacedRestoreDrillKeyMatches,
	readD1PacedRestoreDrillRun,
	readD1PacedRestoreDrillSources,
	recordD1PacedRestoreDrillInterruption,
	releaseD1PacedRestoreDrillLease,
	renewD1PacedRestoreDrillLease,
	setD1PacedRestoreDrillSourceActive,
	type D1PacedRestoreDrillSourceRow,
	type D1PacedRestoreDrillTableCursor,
} from '#worker/dr/d1-paced-restore-drill-progress.ts'

type D1PacedRestoreDrillTableResult = {
	table: string
	manifestCount: number
	restoredCount: number
	liveCount: number | null
	ok: boolean
	error?: string
}

type D1PacedRestoreDrillSourceResult = {
	databaseName: string
	databaseId: string
	day: string
	manifestKey: string
	nightsApplied: number
	tables: Array<D1PacedRestoreDrillTableResult>
	restoreStatements: number
	ok: boolean
	error?: string
}

export type D1PacedRestoreDrillResult = {
	day: string
	skipped: boolean
	reason?: string
	/** True once every bound source has a final result. */
	complete: boolean
	sourcesChecked: number
	sourcesOk: number
	sources: Array<D1PacedRestoreDrillSourceResult>
	/** S3 key of the durable report when written. */
	reportKey?: string
}

function formatUtcDay(date: Date) {
	return date.toISOString().slice(0, 10)
}

function utcDayMinus(day: string, daysBack: number) {
	const date = new Date(`${day}T00:00:00.000Z`)
	date.setUTCDate(date.getUTCDate() - daysBack)
	return date.toISOString().slice(0, 10)
}

/** Durable drill report under staging (mutable) for operator inspection. */
function pacedD1RestoreDrillReportKey(day: string) {
	return `staging/${day}/d1-paced/restore-drill-report.json`
}

async function countLiveTable(
	db: D1Database,
	table: string,
	bookmark: string | null,
): Promise<number | null> {
	const sql = `SELECT COUNT(*) AS n FROM ${quoteSqlIdentifier(table)}`
	try {
		if (bookmark && typeof db.withSession === 'function') {
			const session = db.withSession(bookmark)
			const row = await session.prepare(sql).first<{ n: number }>()
			return row ? Number(row.n) : null
		}
		const row = await db.prepare(sql).first<{ n: number }>()
		return row ? Number(row.n) : null
	} catch (error) {
		reportHandledError('count-restored-d1-table-rows', error)
		return null
	}
}

const checksumMask = 0xffffffffffffffffn
// Wall-clock budget (4 min) is the primary per-tick bound; these ceilings keep
// a single tick comfortably under the 30s Worker CPU limit on large tables.
const defaultTickBytes = 1024 * 1024 * 1024
const defaultTickRows = 1_500_000
const keyBatchMaxChars = 250_000
const keyBatchMaxEntries = 2_000

function keyBatches(values: Iterable<string>) {
	const batches: Array<string> = []
	let batch: Array<string> = []
	let chars = 0
	for (const value of values) {
		if (
			batch.length &&
			(batch.length === keyBatchMaxEntries ||
				chars + value.length > keyBatchMaxChars)
		) {
			batches.push(`[${batch.join(',')}]`)
			batch = []
			chars = 0
		}
		batch.push(value)
		chars += value.length + 1
	}
	if (batch.length) batches.push(`[${batch.join(',')}]`)
	return batches
}

type D1PacedRestoreDrillPhase =
	| 'chain'
	| 'deltas'
	| 'base'
	| 'reconcile'
	| 'checksum'
	| 'live-count'

async function drillOneTable(input: {
	s3: DrBackupS3Client
	source: PacedD1SourceConfig
	db: D1Database
	progressDb: D1Database
	lease: { day: string; token: string; databaseId: string }
	chain: Array<SealedPacedD1Night>
	table: string
	startCursor: D1PacedRestoreDrillTableCursor | null
	onPhase: (phase: D1PacedRestoreDrillPhase) => Promise<void>
	renewLease: () => Promise<void>
	clock: () => number
	nowIso: () => string
	hasBudget: (bytes?: number, rows?: number) => boolean
}): Promise<D1PacedRestoreDrillTableResult | null> {
	const tip = input.chain[input.chain.length - 1]!
	const tipManifest = tip.manifest.tables[input.table]!
	const progressFailure: { error?: unknown } = {}
	const trackProgress =
		<Args extends Array<unknown>, Result>(
			work: (...args: Args) => Promise<Result>,
		) =>
		async (...args: Args) => {
			try {
				return await work(...args)
			} catch (error) {
				progressFailure.error = error
				throw error
			}
		}
	const onPhase = trackProgress(input.onPhase)
	let activePhase: D1PacedRestoreDrillPhase | null = null
	let lastCheckpointMs = input.clock()
	const setTablePhase = async (phase: D1PacedRestoreDrillPhase) => {
		if (activePhase === phase) return
		await onPhase(phase)
		activePhase = phase
	}
	const checkpoint = trackProgress(
		async (
			cursor: D1PacedRestoreDrillTableCursor,
			options: Pick<
				Parameters<typeof checkpointD1PacedRestoreDrillPart>[1],
				'keys' | 'continuePhase' | 'drainPage'
			>,
		) => {
			await input.renewLease()
			await checkpointD1PacedRestoreDrillPart(input.progressDb, {
				...input.lease,
				cursor,
				nowIso: input.nowIso(),
				...options,
			})
		},
	)
	const readPage = trackProgress(() =>
		readD1PacedRestoreDrillChecksumPage(input.progressDb, {
			...input.lease,
			table: input.table,
		}),
	)
	const matchKeys = trackProgress(
		(kind: 'delta' | 'base', keys: Iterable<string>) =>
			readD1PacedRestoreDrillKeyMatches(input.progressDb, {
				...input.lease,
				table: input.table,
				kind,
				batches: keyBatches(
					Array.from(new Set(keys), (key) => JSON.stringify(key)),
				),
			}),
	)

	try {
		// Only the nights since the last full base (or table recreation) apply.
		let base: SealedPacedD1Night | null = null
		const deltas: Array<SealedPacedD1Night> = []
		for (const night of input.chain) {
			const manifest = night.manifest.tables[input.table]
			if (!manifest || manifest.mode === 'full') {
				base = manifest ? night : null
				deltas.length = 0
			} else deltas.push(night)
		}
		const nights = base ? [...deltas, base] : deltas
		let cursor = input.startCursor ?? {
			table: input.table,
			night: 0,
			part: 0,
			tail: '',
			sum: '0',
			count: 0,
			lastKey: null,
			hasDeltas: false,
			deltaMinKey: null,
			deltaMaxKey: null,
			hasExceptions: false,
			reconciled: false,
		}
		while (
			cursor.night < nights.length ||
			(base && cursor.hasExceptions && !cursor.reconciled)
		) {
			const reconcile = cursor.night === nights.length
			const night = reconcile ? base! : nights[cursor.night]!
			const phase = reconcile ? 'reconcile' : night === base ? 'base' : 'deltas'
			await setTablePhase(phase)
			const manifest = night.manifest.tables[input.table]!
			const primaryKey =
				manifest.keyKind === 'primary' ? manifest.pk : undefined
			const nightIndex = cursor.night
			let records: Array<{
				key: string
				hash: string | null
				cells: Array<PacedD1EncodedCell>
			}> = []
			let paused = false
			await streamSealedPacedD1TableLines({
				reader: input.s3,
				source: input.source,
				day: night.manifest.day,
				table: input.table,
				tableManifest: manifest,
				onLine: (line) => {
					const parsed = parsePacedD1DataLine(line, { omitRow: true })
					if (phase !== 'deltas' && parsed.kind === 'D') {
						throw new Error(
							`paced D1 unexpected delete line in full base for ${input.source.name}.${input.table}`,
						)
					}
					const key = JSON.stringify(pacedD1ArtifactKey(parsed.k, primaryKey))
					const hash =
						parsed.kind === 'D'
							? null
							: BigInt(`0x${parsed.h.slice(0, 16)}`).toString(16)
					records.push({ key, hash, cells: parsed.k })
				},
				resume: {
					start: cursor.part,
					tail: cursor.tail,
					onPart: async (next, tail, done, bytes) => {
						const writes = new Map<string, string | null>()
						let { lastKey, count, hasDeltas, hasExceptions } = cursor
						// Keep delta bounds unset if hasDeltas is already true without bounds
						// (e.g. a cursor resumed from an older deploy), so base checks all keys.
						// Permanent: cursors persisted in D1 may span worker deploys.
						const trackDeltaBounds = !(
							hasDeltas &&
							(cursor.deltaMinKey == null || cursor.deltaMaxKey == null)
						)
						let deltaMinKey = trackDeltaBounds
							? (cursor.deltaMinKey ?? null)
							: null
						let deltaMaxKey = trackDeltaBounds
							? (cursor.deltaMaxKey ?? null)
							: null
						let sum = BigInt(`0x${cursor.sum}`)
						if (phase === 'deltas') {
							for (const { key, hash, cells } of records) {
								writes.set(key, hash)
								if (!trackDeltaBounds) continue
								if (
									deltaMinKey === null ||
									comparePacedD1Key(cells, deltaMinKey) < 0
								) {
									deltaMinKey = cells
								}
								if (
									deltaMaxKey === null ||
									comparePacedD1Key(cells, deltaMaxKey) > 0
								) {
									deltaMaxKey = cells
								}
							}
							hasDeltas ||= writes.size > 0
						} else {
							const candidateKeys = reconcile
								? records.map(({ key }) => key)
								: hasDeltas
									? records
											.filter(
												({ cells }) =>
													!deltaMinKey ||
													!deltaMaxKey ||
													(comparePacedD1Key(cells, deltaMinKey) >= 0 &&
														comparePacedD1Key(cells, deltaMaxKey) <= 0),
											)
											.map(({ key }) => key)
									: []
							const matches =
								candidateKeys.length > 0
									? await matchKeys(reconcile ? 'base' : 'delta', candidateKeys)
									: new Set<string>()
							for (const { key, hash, cells } of records) {
								const increasing =
									lastKey === null || comparePacedD1Key(cells, lastKey) > 0
								if (increasing) lastKey = cells
								if (reconcile) {
									// Replay the high-water decisions to remove any original
									// contribution before adding this key's final hash.
									if (!matches.has(key)) continue
									if (increasing) {
										sum -= BigInt(`0x${hash}`)
										count -= 1
									}
									writes.set(key, hash)
								} else if (!matches.has(key)) {
									if (increasing) {
										sum += BigInt(`0x${hash}`)
										count += 1
									} else {
										writes.set(key, hash)
										hasExceptions = true
									}
								}
							}
						}
						cursor = {
							...cursor,
							night: done && !reconcile ? nightIndex + 1 : nightIndex,
							part: done ? 0 : next,
							tail,
							lastKey: done ? null : lastKey,
							hasDeltas,
							deltaMinKey,
							deltaMaxKey,
							hasExceptions,
							reconciled: reconcile && done,
							sum: (sum & checksumMask).toString(16),
							count,
						}
						paused = !input.hasBudget(bytes, records.length)
						const shouldCheckpoint =
							writes.size > 0 ||
							paused ||
							input.clock() - lastCheckpointMs >= leaseRenewEveryMs
						if (shouldCheckpoint) {
							await checkpoint(cursor, {
								keys: {
									kind: phase === 'deltas' ? 'delta' : 'base',
									batches: keyBatches(
										Array.from(writes, (entry) => JSON.stringify(entry)),
									),
								},
								continuePhase: paused ? undefined : phase,
							})
							activePhase = paused ? null : phase
							lastCheckpointMs = input.clock()
						}
						records = []
						return !paused
					},
				},
			})
			if (paused) return null
			if (!reconcile && cursor.night === nightIndex)
				cursor = { ...cursor, night: nightIndex + 1 }
		}

		let sum = BigInt(`0x${cursor.sum}`)
		let restoredCount = cursor.count
		if (cursor.hasDeltas || cursor.hasExceptions) {
			await setTablePhase('checksum')
			while (true) {
				const keys = await readPage()
				if (keys.length === 0) break
				for (const { hash } of keys) {
					if (hash === null) continue
					sum = (sum + BigInt(`0x${hash}`)) & checksumMask
					restoredCount += 1
				}
				cursor = { ...cursor, sum: sum.toString(16), count: restoredCount }
				const more = input.hasBudget(0, keys.length)
				await checkpoint(cursor, {
					drainPage: true,
					continuePhase: more ? 'checksum' : undefined,
				})
				activePhase = more ? 'checksum' : null
				lastCheckpointMs = input.clock()
				if (!more) return null
			}
		}
		const checksum = sum.toString(16).padStart(16, '0')
		const tableOk =
			restoredCount === tipManifest.count && checksum === tipManifest.checksum

		await setTablePhase('live-count')
		const liveCount = await countLiveTable(
			input.db,
			input.table,
			tip.manifest.timeTravelBookmark,
		)
		return {
			table: input.table,
			manifestCount: tipManifest.count,
			restoredCount,
			liveCount,
			ok: tableOk,
			error: tableOk ? undefined : 'restore-checksum-mismatch',
		}
	} catch (error) {
		if ('error' in progressFailure) throw progressFailure.error
		return {
			table: input.table,
			manifestCount: tipManifest.count,
			restoredCount: 0,
			liveCount: null,
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		}
	}
}

async function writeDrillReport(input: {
	s3: DrBackupS3Client
	assertHeld: () => Promise<void>
	day: string
	result: D1PacedRestoreDrillResult
	finishedAt: string
}): Promise<string> {
	const key = pacedD1RestoreDrillReportKey(input.day)
	const body = `${JSON.stringify(
		{
			schemaVersion: 1,
			kind: 'paced-d1-restore-drill-report',
			finishedAt: input.finishedAt,
			...input.result,
		},
		null,
		2,
	)}\n`
	const guarded = guardDrBackupS3Writes(input.s3, {
		assertHeld: input.assertHeld,
	})
	await guarded.put(key, body, { contentType: 'application/json' })
	return key
}

/** Thrown for drill failures so the lane catch applies the drill fingerprint. */
export class D1PacedRestoreDrillError extends Error {
	readonly kind: PacedRestoreDrillFailureKind
	readonly checkpoint: PacedRestoreDrillCheckpoint
	constructor(
		message: string,
		input: {
			kind: PacedRestoreDrillFailureKind
			checkpoint: PacedRestoreDrillCheckpoint
		},
	) {
		super(message)
		this.name = 'D1PacedRestoreDrillError'
		this.kind = input.kind
		this.checkpoint = input.checkpoint
	}
}

const defaultTickBudgetMs = 4 * 60_000
const leaseMs = 6 * 60_000
const leaseRenewEveryMs = 30_000

function captureDrillInterruption(checkpoint: PacedRestoreDrillCheckpoint) {
	console.error('dr_d1_paced_restore_drill_interrupted', checkpoint)
	Sentry.withScope((scope) => {
		scope.setTag('scheduled.lane', pacedRestoreDrillLane)
		applyPacedRestoreDrillSentryScope(scope, {
			kind: 'interrupted',
			checkpoint,
		})
		Sentry.captureMessage(
			`paced D1 restore drill interrupted: ${checkpoint.source ?? 'unknown'} ${checkpoint.phase ?? 'unknown'}${checkpoint.table ? ` ${checkpoint.table}` : ''}`,
			'fatal',
		)
	})
}

function sourceResultFromRow(
	row: D1PacedRestoreDrillSourceRow,
): D1PacedRestoreDrillSourceResult {
	if (isRecord(row.result)) {
		return row.result as D1PacedRestoreDrillSourceResult
	}
	return {
		databaseName: row.databaseName,
		databaseId: row.databaseId,
		day: row.day,
		manifestKey: '',
		nightsApplied: 0,
		tables: row.tables,
		restoreStatements: 0,
		ok: row.status === 'passed',
		error: row.error ?? undefined,
	}
}

function isTerminal(row: D1PacedRestoreDrillSourceRow | undefined) {
	return row?.status === 'passed' || row?.status === 'failed'
}

/**
 * Drill one source, yielding at a durable checkpoint when out of budget.
 */
async function drillSourceSlice(input: {
	s3: DrBackupS3Client
	progressDb: D1Database
	source: PacedD1SourceConfig
	db: D1Database
	day: string
	token: string
	row: D1PacedRestoreDrillSourceRow
	clock: () => number
	hasBudget: (bytes?: number, rows?: number) => boolean
	renewLease: () => Promise<void>
}) {
	const nowIso = () => new Date(input.clock()).toISOString()
	const lease = {
		day: input.day,
		token: input.token,
		databaseId: input.source.id,
	}
	const setPhase = (table: string | null, phase: D1PacedRestoreDrillPhase) =>
		setD1PacedRestoreDrillSourceActive(input.progressDb, {
			...lease,
			table,
			phase,
			nowIso: nowIso(),
		})
	const finish = async (result: D1PacedRestoreDrillSourceResult) => {
		await finishD1PacedRestoreDrillSource(input.progressDb, {
			...lease,
			status: result.ok ? 'passed' : 'failed',
			tables: result.tables,
			result,
			error: result.error ?? null,
			nowIso: nowIso(),
		})
	}

	await setPhase(null, 'chain')
	let chain: Array<SealedPacedD1Night>
	try {
		chain = await loadVerifiedPacedD1NightChain({
			reader: input.s3,
			source: input.source,
			day: input.day,
		})
	} catch (error) {
		reportHandledError('load-paced-d1-restore-chain', error)
		await finish({
			databaseName: input.source.name,
			databaseId: input.source.id,
			day: input.day,
			manifestKey: '',
			nightsApplied: 0,
			tables: input.row.tables,
			restoreStatements: 0,
			ok: false,
			error: error instanceof Error ? error.message : String(error),
		})
		return
	}
	if (chain.length === 0) {
		await finish({
			databaseName: input.source.name,
			databaseId: input.source.id,
			day: input.day,
			manifestKey: pacedD1SealedManifestKey(
				pacedD1RetentionTierForDay(input.day),
				input.source.id,
				input.day,
			),
			nightsApplied: 0,
			tables: [],
			restoreStatements: 0,
			ok: false,
			error: 'sealed-manifest-missing',
		})
		return
	}

	const tip = chain[chain.length - 1]!
	const tables = [...input.row.tables]
	const done = new Set(tables.map((table) => table.table))
	for (const table of Object.keys(tip.manifest.tables)) {
		if (done.has(table)) continue
		if (!input.hasBudget()) {
			await clearD1PacedRestoreDrillSourceActive(input.progressDb, {
				...lease,
				nowIso: nowIso(),
			})
			return
		}
		const result = await drillOneTable({
			s3: input.s3,
			source: input.source,
			db: input.db,
			progressDb: input.progressDb,
			lease,
			chain,
			table,
			startCursor:
				input.row.tableCursor?.table === table ? input.row.tableCursor : null,
			onPhase: (phase) => setPhase(table, phase),
			renewLease: input.renewLease,
			clock: input.clock,
			nowIso,
			hasBudget: input.hasBudget,
		})
		if (!result) return
		tables.push(result)
		await checkpointD1PacedRestoreDrillSource(input.progressDb, {
			...lease,
			tables,
			nowIso: nowIso(),
		})
	}

	const ok = tables.every((table) => table.ok)
	await finish({
		databaseName: input.source.name,
		databaseId: input.source.id,
		day: tip.manifest.day,
		manifestKey: tip.key,
		nightsApplied: chain.length,
		tables,
		// Statement emission skipped in streaming drill (row bodies not retained).
		restoreStatements: 0,
		ok,
		error: ok ? undefined : 'table-mismatch',
	})
}

/**
 * Weekly drill, resumable across cron ticks. Each tick takes a D1 lease,
 * reports any tick that died mid-table (OOM/timeout) to Sentry with source and
 * phase, drills the next unfinished source for one budget with per-part
 * checkpoints in APP_DB, and once every source is done writes the R2 report
 * and throws on mismatch so the lane alerts.
 */
export async function runD1PacedRestoreDrillTick(input: {
	env: Env
	now: Date
	s3?: DrBackupS3Client
	/** Override which UTC day to drill (defaults to yesterday). */
	day?: string
	/** Wall-clock budget for this tick (defaults to 4 minutes). */
	budgetMs?: number
	budgetBytes?: number
	budgetRows?: number
	clock?: () => number
}): Promise<D1PacedRestoreDrillResult> {
	const today = formatUtcDay(input.now)
	const day = input.day ?? utcDayMinus(today, 1)
	// A delayed cron message can be older than the entire lease. Its scheduled
	// time selects the drill day, but ownership starts when the worker runs.
	const clock = input.clock ?? Date.now
	const deadlineMs = clock() + (input.budgetMs ?? defaultTickBudgetMs)
	let remainingBytes = input.budgetBytes ?? defaultTickBytes
	let remainingRows = input.budgetRows ?? defaultTickRows
	const hasBudget = (bytes = 0, rows = 0) => {
		remainingBytes -= bytes
		remainingRows -= rows
		return remainingBytes > 0 && remainingRows > 0 && clock() < deadlineMs
	}
	const empty = (reason: string): D1PacedRestoreDrillResult => ({
		day,
		skipped: true,
		reason,
		complete: false,
		sourcesChecked: 0,
		sourcesOk: 0,
		sources: [],
	})

	if (!isD1PacedRestoreDrillConfigured(input.env)) {
		return empty('not-configured')
	}
	const config = readDrBackupS3Config(input.env)
	if (!config) return empty('not-configured')

	let sources: Array<PacedD1SourceConfig>
	try {
		sources = parseD1PacedSources(input.env.DR_D1_PACED_SOURCES)
	} catch (error) {
		return empty(
			error instanceof Error ? error.message : 'invalid-paced-sources',
		)
	}
	if (sources.length === 0) return empty('sources-unset')

	const bound = sources.flatMap((source) => {
		const db = resolvePacedD1Binding(input.env, source.binding)
		return db ? [{ source, db }] : []
	})
	if (bound.length === 0) {
		throw new D1PacedRestoreDrillError(
			'paced D1 restore drill: no bound sources to check',
			{
				kind: 'error',
				checkpoint: { day, source: null, table: null, phase: null },
			},
		)
	}

	const s3 = input.s3 ?? createDrBackupS3Client(config)
	const progressDb = input.env.APP_DB
	const nowIso = () => new Date(clock()).toISOString()
	const prune = () => {
		const nowMs = clock()
		const yesterday = utcDayMinus(formatUtcDay(new Date(nowMs)), 1)
		return pruneD1PacedRestoreDrillKeys(progressDb, {
			day,
			expiredBefore: day < yesterday ? day : yesterday,
			nowMs,
			nowIso: new Date(nowMs).toISOString(),
		})
	}
	await ensureD1PacedRestoreDrillRun(progressDb, {
		day,
		sources: bound.map(({ source }) => source),
		nowIso: nowIso(),
	})

	const summarize = (
		rows: Array<D1PacedRestoreDrillSourceRow>,
		extra: Partial<D1PacedRestoreDrillResult>,
	): D1PacedRestoreDrillResult => {
		const finished = bound.flatMap(({ source }) => {
			const row = rows.find((entry) => entry.databaseId === source.id)
			return row && isTerminal(row) ? [sourceResultFromRow(row)] : []
		})
		return {
			day,
			skipped: false,
			complete: finished.length === bound.length,
			sourcesChecked: bound.length,
			sourcesOk: finished.filter((result) => result.ok).length,
			sources: finished,
			...extra,
		}
	}

	const run = await readD1PacedRestoreDrillRun(progressDb, day)
	if (run && run.status !== 'running') {
		await prune()
		return summarize(await readD1PacedRestoreDrillSources(progressDb, day), {
			skipped: true,
			reason: 'already-finished',
			reportKey: run.reportKey ?? undefined,
		})
	}

	const token = crypto.randomUUID()
	let lastRenewMs = clock()
	const claimed = await claimD1PacedRestoreDrillLease(progressDb, {
		day,
		token,
		nowMs: lastRenewMs,
		leaseMs,
	})
	if (!claimed) {
		return summarize(await readD1PacedRestoreDrillSources(progressDb, day), {
			skipped: true,
			reason: 'lease-held',
		})
	}
	const renewLease = async (force = false) => {
		const nowMs = clock()
		if (!force && nowMs - lastRenewMs < leaseRenewEveryMs) return
		await renewD1PacedRestoreDrillLease(progressDb, {
			day,
			token,
			nowMs,
			leaseMs,
		})
		lastRenewMs = nowMs
	}

	try {
		let rows = await readD1PacedRestoreDrillSources(progressDb, day)
		// An active marker under an expired lease means the previous tick died
		// mid-phase (isolate OOM / CPU / wall limit). Report it with source and
		// phase; a second death on the same source fails the table it died on.
		for (const row of rows) {
			if (row.status !== 'running' || row.activePhase === null) continue
			captureDrillInterruption({
				day,
				source: row.databaseName,
				table: row.activeTable,
				phase: row.activePhase,
			})
			await recordD1PacedRestoreDrillInterruption(progressDb, {
				row,
				token,
				nowIso: nowIso(),
			})
		}
		rows = await readD1PacedRestoreDrillSources(progressDb, day)

		const pastDeadline =
			input.day === undefined && isPastD1PacedRestoreDrillDeadline(input.now)
		const next = bound.find(
			({ source }) =>
				!isTerminal(rows.find((row) => row.databaseId === source.id)),
		)
		if (next && pastDeadline) {
			for (const { source } of bound) {
				const row = rows.find((entry) => entry.databaseId === source.id)
				if (isTerminal(row)) continue
				await finishD1PacedRestoreDrillSource(progressDb, {
					day,
					token,
					databaseId: source.id,
					status: 'failed',
					tables: row?.tables ?? [],
					result: null,
					error: 'deadline-exceeded',
					nowIso: nowIso(),
				})
			}
		} else if (next) {
			const row = rows.find((entry) => entry.databaseId === next.source.id)!
			await drillSourceSlice({
				s3,
				progressDb,
				source: next.source,
				db: next.db,
				day,
				token,
				row,
				clock,
				hasBudget,
				renewLease,
			})
		}

		rows = await readD1PacedRestoreDrillSources(progressDb, day)
		const inProgress = summarize(rows, {})
		if (!inProgress.complete) {
			console.info(
				'dr_d1_paced_restore_drill_progress',
				JSON.stringify({
					day,
					sources: rows.map((row) => ({
						source: row.databaseName,
						status: row.status,
						tablesDone: row.tables.length,
					})),
				}),
			)
			return { ...inProgress, reason: 'in-progress' }
		}

		const drillResult = inProgress
		try {
			drillResult.reportKey = await writeDrillReport({
				s3,
				assertHeld: () => renewLease(true),
				day,
				result: drillResult,
				finishedAt: nowIso(),
			})
		} catch (error) {
			if (error instanceof D1PacedRestoreDrillLeaseLostError) throw error
			console.error('dr_d1_paced_restore_drill_report_failed', error)
		}
		const failedSources = drillResult.sources.filter((result) => !result.ok)
		const failedSummary = failedSources
			.map((result) => `${result.databaseName}:${result.error ?? 'failed'}`)
			.join(', ')
		await finishD1PacedRestoreDrillRun(progressDb, {
			day,
			token,
			status: failedSources.length === 0 ? 'passed' : 'failed',
			sourcesTotal: bound.length,
			sourcesOk: drillResult.sourcesOk,
			reportKey: drillResult.reportKey ?? null,
			error: failedSources.length === 0 ? null : failedSummary,
			nowIso: nowIso(),
		})
		console.info('dr_d1_paced_restore_drill', JSON.stringify(drillResult))
		// A real mismatch outranks a deadline miss for grouping.
		const firstFailed =
			failedSources.find((result) => result.error !== 'deadline-exceeded') ??
			failedSources[0]
		if (firstFailed) {
			const failedTable = firstFailed.tables.find((table) => !table.ok)
			throw new D1PacedRestoreDrillError(
				`paced D1 restore drill failed for ${day}: ${failedSummary} (${drillResult.sourcesOk}/${bound.length} ok)`,
				{
					kind:
						firstFailed.error === 'deadline-exceeded' ? 'deadline' : 'mismatch',
					checkpoint: {
						day,
						source: firstFailed.databaseName,
						table: failedTable?.table ?? null,
						phase: 'verify',
					},
				},
			)
		}
		return drillResult
	} finally {
		await releaseD1PacedRestoreDrillLease(progressDb, { day, token })
		await prune()
	}
}
