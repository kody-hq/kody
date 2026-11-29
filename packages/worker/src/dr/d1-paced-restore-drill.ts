// effect-edge: shared paced D1 readers take Promise-returning reader and onPart callbacks
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { recoverThrown } from '#worker/admin/recover-thrown.ts'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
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
import { parsePacedD1DataLine } from '@kody-internal/shared/backup-d1-paced-encode.ts'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import { quoteSqlIdentifier } from '@kody-internal/shared/sql-literals.ts'
import {
	createDrBackupS3Client,
	readDrBackupS3Config,
	type DrBackupS3Client,
} from '#worker/dr/backup-s3.ts'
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
	type PacedD1ObjectReader,
	type SealedPacedD1Night,
} from '@kody-internal/shared/backup-d1-paced-read.ts'
import {
	checkpointD1PacedRestoreDrillSource,
	claimD1PacedRestoreDrillLease,
	ensureD1PacedRestoreDrillRun,
	finishD1PacedRestoreDrillRun,
	finishD1PacedRestoreDrillSource,
	readD1PacedRestoreDrillRun,
	readD1PacedRestoreDrillSources,
	recordD1PacedRestoreDrillInterruption,
	releaseD1PacedRestoreDrillLease,
	setD1PacedRestoreDrillSourceActive,
	type D1PacedRestoreDrillSourceRow,
} from '#worker/dr/d1-paced-restore-drill-progress.ts'

/** Promise view of the S3 client for the shared paced D1 readers. */
function pacedD1Reader(s3: DrBackupS3Client): PacedD1ObjectReader {
	return {
		getText: (key) => runEdge(s3.getText(key)),
		getBytes: (key) => runEdge(s3.getBytes(key)),
	}
}

function onPartToPromise(
	onPart: (() => Effect.Effect<void, unknown>) | undefined,
): (() => Promise<void>) | undefined {
	return onPart ? () => runEdge(onPart()) : undefined
}

export type D1PacedRestoreDrillTableResult = {
	table: string
	manifestCount: number
	restoredCount: number
	liveCount: number | null
	ok: boolean
	error?: string
}

export type D1PacedRestoreDrillSourceResult = {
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
export function pacedD1RestoreDrillReportKey(day: string) {
	return `staging/${day}/d1-paced/restore-drill-report.json`
}

const countLiveTable = Effect.fn('d1-paced-restore-drill.countLiveTable')(
	function* (
		db: D1Database,
		table: string,
		bookmark: string | null,
	): Effect.fn.Return<number | null, unknown> {
		const sql = `SELECT COUNT(*) AS n FROM ${quoteSqlIdentifier(table)}`
		const tried = yield* Effect.gen(function* () {
			if (bookmark && typeof db.withSession === 'function') {
				const session = db.withSession(bookmark)
				const row = yield* d1('d1-paced-restore-drill.countLiveTable', () =>
					session.prepare(sql).first<{ n: number }>(),
				)
				return { done: true as const, value: row ? Number(row.n) : null }
			}
			const row = yield* d1('d1-paced-restore-drill.countLiveTable', () =>
				db.prepare(sql).first<{ n: number }>(),
			)
			return { done: true as const, value: row ? Number(row.n) : null }
		}).pipe(
			recoverThrown(() =>
				Effect.sync(() => {
					return { done: true as const, value: null }
				}),
			),
		)
		return tried.value
	},
)

const checksumMask = 0xffffffffffffffffn

/**
 * Parse a data line into primitives only (rowid number + 64-bit hash prefix).
 * Keeping `parsed.h` would keep a V8 sliced string that pins the whole part
 * body in memory, which is how the first drill held every APP_DB part at once.
 */
function readCompactLine(line: string): { rowid: number; hash: bigint | null } {
	const parsed = parsePacedD1DataLine(line)
	const rowid = Number(parsed.k[0])
	if (parsed.kind === 'D') return { rowid, hash: null }
	return { rowid, hash: BigInt(`0x${parsed.h.slice(0, 16)}`) }
}

export type D1PacedRestoreDrillPhase =
	| 'chain'
	| 'deltas'
	| 'base'
	| 'live-count'

/**
 * Verify one table's tip checksum with memory bounded by one part body plus
 * the rows touched by deltas since the last `full` base:
 * 1) stream delta nights into rowid -> hash (null = deleted),
 * 2) stream the base, summing hashes of rows the deltas did not touch,
 * 3) add surviving delta hashes.
 * Same result as replaying the chain into a rowid map, without the map.
 */
const drillOneTable = Effect.fn('d1-paced-restore-drill.drillOneTable')(
	function* (input: {
		s3: DrBackupS3Client
		source: PacedD1SourceConfig
		db: D1Database
		chain: Array<SealedPacedD1Night>
		table: string
		onPhase: (phase: D1PacedRestoreDrillPhase) => Effect.Effect<void, unknown>
		onPart?: () => Effect.Effect<void, unknown>
	}): Effect.fn.Return<D1PacedRestoreDrillTableResult, unknown> {
		const tip = input.chain[input.chain.length - 1]!
		const tipManifest = tip.manifest.tables[input.table]
		if (!tipManifest) {
			return {
				table: input.table,
				manifestCount: 0,
				restoredCount: 0,
				liveCount: null,
				ok: false,
				error: 'missing-from-tip-manifest',
			}
		}

		// Progress-store failures (D1 busy, lease renew) are not table verdicts:
		// rethrow them so the tick fails and the marker is retried next tick.
		const progressFailure: { error?: unknown } = {}
		const trackProgress =
			<Args extends Array<unknown>>(
				write: (...args: Args) => Effect.Effect<void, unknown>,
			) =>
			(...args: Args) =>
				write(...args).pipe(
					Effect.onError((cause) =>
						Cause.hasInterrupts(cause)
							? Effect.void
							: Effect.sync(() => {
									progressFailure.error = Cause.squash(cause)
								}),
					),
				)
		const onPhase = trackProgress(input.onPhase)
		const onPart = input.onPart ? trackProgress(input.onPart) : undefined
		const sharedOnPart = onPartToPromise(onPart)

		const tried2 = yield* Effect.gen(function* () {
			// A night that omits the table drops it, so only the trailing run of
			// nights that include it matters; its last `full` night is the base.
			let segmentStart = 0
			input.chain.forEach((night, index) => {
				if (!night.manifest.tables[input.table]) segmentStart = index + 1
			})
			let baseIndex = -1
			for (let index = segmentStart; index < input.chain.length; index += 1) {
				if (input.chain[index]!.manifest.tables[input.table]!.mode === 'full') {
					baseIndex = index
				}
			}

			yield* onPhase('deltas')
			const touched = new Map<number, bigint | null>()
			const deltaStart = baseIndex >= 0 ? baseIndex + 1 : segmentStart
			for (let index = deltaStart; index < input.chain.length; index += 1) {
				const night = input.chain[index]!
				yield* legacy('streamSealedPacedD1TableLines', () =>
					streamSealedPacedD1TableLines({
						reader: pacedD1Reader(input.s3),
						source: input.source,
						day: night.manifest.day,
						table: input.table,
						tableManifest: night.manifest.tables[input.table]!,
						onLine: (line) => {
							const { rowid, hash } = readCompactLine(line)
							touched.set(rowid, hash)
						},
						onPart: sharedOnPart,
					}),
				)
			}

			yield* onPhase('base')
			let sum = 0n
			let restoredCount = 0
			if (baseIndex >= 0) {
				const base = input.chain[baseIndex]!
				// A restore replays lines into a rowid map, so a rowid the base
				// carries twice restores once with its last line. Bases are written
				// in rowid order, so the first pass only notes rowids that arrive
				// out of order; a base with any is streamed again to settle them.
				const streamBase = Effect.fnUntraced(function* (
					repeated: ReadonlySet<number> | null,
				) {
					const lastLine = new Map<number, bigint>()
					const outOfOrder = new Set<number>()
					let maxRowid = -Infinity
					sum = 0n
					restoredCount = 0
					yield* legacy('streamSealedPacedD1TableLines', () =>
						streamSealedPacedD1TableLines({
							reader: pacedD1Reader(input.s3),
							source: input.source,
							day: base.manifest.day,
							table: input.table,
							tableManifest: base.manifest.tables[input.table]!,
							onLine: (line) => {
								const { rowid, hash } = readCompactLine(line)
								if (hash === null) {
									throw new Error(
										`paced D1 unexpected delete line in full base for ${input.source.name}.${input.table}`,
									)
								}
								if (rowid <= maxRowid) outOfOrder.add(rowid)
								else maxRowid = rowid
								if (touched.has(rowid)) return
								if (repeated?.has(rowid)) {
									lastLine.set(rowid, hash)
									return
								}
								sum = (sum + hash) & checksumMask
								restoredCount += 1
							},
							onPart: sharedOnPart,
						}),
					)
					for (const hash of lastLine.values()) {
						sum = (sum + hash) & checksumMask
						restoredCount += 1
					}
					return outOfOrder
				})
				const outOfOrder = yield* streamBase(null)
				if (outOfOrder.size > 0) yield* streamBase(outOfOrder)
			}
			for (const hash of touched.values()) {
				if (hash === null) continue
				sum = (sum + hash) & checksumMask
				restoredCount += 1
			}
			const checksum = sum.toString(16).padStart(16, '0')
			const tableOk =
				restoredCount === tipManifest.count && checksum === tipManifest.checksum

			yield* onPhase('live-count')
			const liveCount = yield* countLiveTable(
				input.db,
				input.table,
				tip.manifest.timeTravelBookmark,
			)
			return {
				done: true as const,
				value: {
					table: input.table,
					manifestCount: tipManifest.count,
					restoredCount,
					liveCount,
					ok: tableOk,
					error: tableOk ? undefined : 'restore-checksum-mismatch',
				},
			}
		}).pipe(
			recoverThrown((error) =>
				Effect.gen(function* () {
					if ('error' in progressFailure)
						return yield* Effect.fail(progressFailure.error)
					return {
						done: true as const,
						value: {
							table: input.table,
							manifestCount: tipManifest.count,
							restoredCount: 0,
							liveCount: null,
							ok: false,
							error: error instanceof Error ? error.message : String(error),
						},
					}
				}),
			),
		)
		return tried2.value
	},
)

const writeDrillReport = Effect.fn('d1-paced-restore-drill.writeDrillReport')(
	function* (input: {
		s3: DrBackupS3Client
		day: string
		result: D1PacedRestoreDrillResult
		finishedAt: string
	}): Effect.fn.Return<string, unknown> {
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
		yield* input.s3.put(key, body, { contentType: 'application/json' })
		return key
	},
)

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
 * Drill one source for at most one tick budget, checkpointing after every
 * table. Returns when the source finishes or the budget runs out.
 */
const drillSourceSlice = Effect.fn('d1-paced-restore-drill.drillSourceSlice')(
	function* (input: {
		s3: DrBackupS3Client
		progressDb: D1Database
		source: PacedD1SourceConfig
		db: D1Database
		day: string
		row: D1PacedRestoreDrillSourceRow
		clock: () => number
		deadlineMs: number
		renewLease: () => Effect.Effect<void, unknown>
	}) {
		const nowIso = () => new Date(input.clock()).toISOString()
		const setPhase = (table: string | null, phase: D1PacedRestoreDrillPhase) =>
			setD1PacedRestoreDrillSourceActive(input.progressDb, {
				day: input.day,
				databaseId: input.source.id,
				table,
				phase,
				nowIso: nowIso(),
			})
		const finish = Effect.fnUntraced(function* (
			result: D1PacedRestoreDrillSourceResult,
		) {
			yield* finishD1PacedRestoreDrillSource(input.progressDb, {
				day: input.day,
				databaseId: input.source.id,
				status: result.ok ? 'passed' : 'failed',
				tables: result.tables,
				result,
				error: result.error ?? null,
				nowIso: nowIso(),
			})
		})

		yield* setPhase(null, 'chain')
		const tried3 = yield* Effect.gen(function* () {
			return {
				done: false as const,
				value: yield* legacy('loadVerifiedPacedD1NightChain', () =>
					loadVerifiedPacedD1NightChain({
						reader: pacedD1Reader(input.s3),
						source: input.source,
						day: input.day,
					}),
				),
			}
		}).pipe(
			recoverThrown((error) =>
				Effect.gen(function* () {
					yield* finish({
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
					return { done: true as const, value: undefined }
				}),
			),
		)
		if (tried3.done) return tried3.value
		const chain: Array<SealedPacedD1Night> = tried3.value
		if (chain.length === 0) {
			yield* finish({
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
			if (input.clock() >= input.deadlineMs) {
				yield* checkpointD1PacedRestoreDrillSource(input.progressDb, {
					day: input.day,
					databaseId: input.source.id,
					tables,
					nowIso: nowIso(),
				})
				return
			}
			const result = yield* drillOneTable({
				s3: input.s3,
				source: input.source,
				db: input.db,
				chain,
				table,
				onPhase: (phase) => setPhase(table, phase),
				onPart: input.renewLease,
			})
			tables.push(result)
			yield* checkpointD1PacedRestoreDrillSource(input.progressDb, {
				day: input.day,
				databaseId: input.source.id,
				tables,
				nowIso: nowIso(),
			})
		}

		const ok = tables.every((table) => table.ok)
		yield* finish({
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
	},
)

/**
 * Weekly drill, resumable across cron ticks. Each tick takes a D1 lease,
 * reports any tick that died mid-table (OOM/timeout) to Sentry with source and
 * phase, drills the next unfinished source for one budget with per-table
 * checkpoints in APP_DB, and once every source is done writes the R2 report
 * and throws on mismatch so the lane alerts.
 */
export const runD1PacedRestoreDrillTick = Effect.fn(
	'd1-paced-restore-drill.runD1PacedRestoreDrillTick',
)(function* (input: {
	env: Env
	now: Date
	s3?: DrBackupS3Client
	/** Override which UTC day to drill (defaults to yesterday). */
	day?: string
	/** Wall-clock budget for this tick (defaults to 4 minutes). */
	budgetMs?: number
	clock?: () => number
}): Effect.fn.Return<D1PacedRestoreDrillResult, unknown> {
	const today = formatUtcDay(input.now)
	const day = input.day ?? utcDayMinus(today, 1)
	const startMs = input.now.getTime()
	const wallStart = yield* Clock.currentTimeMillis
	const wallClock = yield* Clock.Clock
	const clock =
		input.clock ??
		(() => startMs + (wallClock.currentTimeMillisUnsafe() - wallStart))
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

	const tried4 = yield* Effect.sync(() => {
		return {
			done: false as const,
			value: parseD1PacedSources(input.env.DR_D1_PACED_SOURCES),
		}
	}).pipe(
		recoverThrown((error) =>
			Effect.sync(() => {
				return {
					done: true as const,
					value: empty(
						error instanceof Error ? error.message : 'invalid-paced-sources',
					),
				}
			}),
		),
	)
	if (tried4.done) return tried4.value
	const sources: Array<PacedD1SourceConfig> = tried4.value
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
	yield* ensureD1PacedRestoreDrillRun(progressDb, {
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

	const run = yield* readD1PacedRestoreDrillRun(progressDb, day)
	if (run && run.status !== 'running') {
		return summarize(yield* readD1PacedRestoreDrillSources(progressDb, day), {
			skipped: true,
			reason: 'already-finished',
			reportKey: run.reportKey ?? undefined,
		})
	}

	const token = crypto.randomUUID()
	const claimed = yield* claimD1PacedRestoreDrillLease(progressDb, {
		day,
		token,
		nowMs: clock(),
		leaseMs,
	})
	if (!claimed) {
		return summarize(yield* readD1PacedRestoreDrillSources(progressDb, day), {
			skipped: true,
			reason: 'lease-held',
		})
	}
	let lastRenewMs = clock()
	const renewLease = Effect.fnUntraced(function* () {
		if (clock() - lastRenewMs < leaseRenewEveryMs) return
		lastRenewMs = clock()
		yield* claimD1PacedRestoreDrillLease(progressDb, {
			day,
			token,
			nowMs: lastRenewMs,
			leaseMs,
		})
	})

	const attempt = yield* Effect.exit(
		Effect.gen(function* () {
			let rows = yield* readD1PacedRestoreDrillSources(progressDb, day)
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
				yield* recordD1PacedRestoreDrillInterruption(progressDb, {
					day,
					databaseId: row.databaseId,
					nowIso: nowIso(),
				})
				// Retry once per table: fail only a repeat death on the same table.
				if (row.lastInterruptedTable !== (row.activeTable ?? '(chain)'))
					continue
				const error = `interrupted-${row.activePhase}`
				if (row.activeTable === null) {
					yield* finishD1PacedRestoreDrillSource(progressDb, {
						day,
						databaseId: row.databaseId,
						status: 'failed',
						tables: row.tables,
						result: null,
						error,
						nowIso: nowIso(),
					})
					continue
				}
				yield* checkpointD1PacedRestoreDrillSource(progressDb, {
					day,
					databaseId: row.databaseId,
					tables: [
						...row.tables,
						{
							table: row.activeTable,
							manifestCount: 0,
							restoredCount: 0,
							liveCount: null,
							ok: false,
							error,
						},
					],
					nowIso: nowIso(),
				})
			}
			rows = yield* readD1PacedRestoreDrillSources(progressDb, day)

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
					yield* finishD1PacedRestoreDrillSource(progressDb, {
						day,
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
				yield* drillSourceSlice({
					s3,
					progressDb,
					source: next.source,
					db: next.db,
					day,
					row,
					clock,
					deadlineMs: clock() + (input.budgetMs ?? defaultTickBudgetMs),
					renewLease,
				})
			}

			rows = yield* readD1PacedRestoreDrillSources(progressDb, day)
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
			yield* Effect.gen(function* () {
				drillResult.reportKey = yield* writeDrillReport({
					s3,
					day,
					result: drillResult,
					finishedAt: nowIso(),
				})
			}).pipe(
				recoverThrown((error) =>
					Effect.sync(() => {
						console.error('dr_d1_paced_restore_drill_report_failed', error)
					}),
				),
			)
			const failedSources = drillResult.sources.filter((result) => !result.ok)
			const failedSummary = failedSources
				.map((result) => `${result.databaseName}:${result.error ?? 'failed'}`)
				.join(', ')
			yield* finishD1PacedRestoreDrillRun(progressDb, {
				day,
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
							firstFailed.error === 'deadline-exceeded'
								? 'deadline'
								: 'mismatch',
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
		}),
	)
	yield* releaseD1PacedRestoreDrillLease(progressDb, { day, token })
	return yield* attempt
})
