// effect-edge: shared paced D1 walker takes Promise-returning writer, index reader, and onPage callbacks
import * as Effect from 'effect/Effect'
import { recoverThrown } from '#worker/admin/recover-thrown.ts'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import { parsePacedD1PartsPointer } from '@kody-internal/shared/backup-d1-paced-read.ts'
import {
	pacedD1BackupSchemaVersion,
	pacedD1ForceFullBaseRequestKey,
	pacedD1ForcesFullBase,
	type PacedD1NightManifest,
	type PacedD1ProgressCursor,
	pacedD1RetentionTierForDay,
	pacedD1SealedIndexKey,
	pacedD1SealedIndexPartKey,
	pacedD1SealedManifestKey,
	pacedD1StagingDataKey,
	pacedD1StagingDataPartKey,
	pacedD1StagingIndexKey,
	pacedD1StagingIndexPartKey,
	pacedD1StagingManifestKey,
	pacedD1StagingNightMetaKey,
	pacedD1StagingPrefix,
	pacedD1StagingProgressKey,
	type PacedD1TableManifest,
	parsePacedD1NightManifest,
	parsePacedD1ProgressCursor,
} from '@kody-internal/shared/backup-d1-paced.ts'
import {
	parsePacedD1IndexLine,
	sha256HexOfBytes,
	sha256HexOfText,
	type PacedD1IndexEntry,
} from '@kody-internal/shared/backup-d1-paced-encode.ts'
import {
	buildPacedD1NightManifest,
	createMemoryPacedD1IndexReader,
	discoverPacedD1Schema,
	resolvePacedD1TableMode,
	summarizePacedQueryMs,
	walkPacedD1Table,
	type PacedD1Database,
	type PacedD1DiscoveredTable,
	type PacedD1IndexReader,
	type PacedD1SchemaSnapshot,
	type PacedD1TableArtifactWriter,
	type PacedD1WalkerOptions,
} from '@kody-internal/shared/backup-d1-paced-walker.ts'
import {
	createDrBackupS3Client,
	readDrBackupS3Config,
	type DrBackupS3Client,
} from '#worker/dr/backup-s3.ts'
import {
	d1PacedBackupCatchUpLookbackDays,
	isD1PacedBackupConfigured,
	shouldRunD1PacedBackupCatchUpCron,
	shouldRunD1PacedBackupCron,
} from '#worker/dr/d1-paced-backup-schedule.ts'
import {
	claimD1PacedBackupLease,
	guardDrBackupS3Writes,
} from '#worker/dr/d1-paced-backup-lease.ts'
import {
	parseD1PacedSources,
	resolvePacedD1Binding,
	type PacedD1SourceConfig,
} from '#worker/dr/d1-paced-backup-sources.ts'
import { sealPacedD1SourceNight } from '#worker/dr/d1-paced-backup-seal.ts'

export {
	d1PacedBackupCatchUpLookbackDays,
	isD1PacedBackupConfigured,
	shouldRunD1PacedBackupCatchUpCron,
	shouldRunD1PacedBackupCron,
	shouldRunD1PacedBackupWatchdogCron,
	shouldRunD1PacedRestoreDrillCron,
	shouldRunD1PacedFreshnessCron,
} from '#worker/dr/d1-paced-backup-schedule.ts'
export {
	parseD1PacedSources,
	resolvePacedD1Binding,
	type PacedD1SourceBinding,
	type PacedD1SourceConfig,
} from '#worker/dr/d1-paced-backup-sources.ts'
export {
	sealPacedD1SourceNight,
	type SealPacedD1SourceNightResult,
} from '#worker/dr/d1-paced-backup-seal.ts'

/** Default wall budget for a paced D1 tick. Full-base nights use a larger budget. */
export const d1PacedBackupRunTimeBudgetMs = 45_000

/**
 * Flush a staging part when in-tick TSV buffers reach this many UTF-8 bytes
 * at a page boundary (data + index). Not a hard heap bound: trailing deletes
 * can accumulate until the next `onPage`.
 */
export const d1PacedBackupPartMaxBytes = 4 * 1024 * 1024

/**
 * Soft per-table emitted-byte budget. Once flushed bytes for this table walk
 * hit this cap, the walker stops between pages so the next tick resumes even
 * if wall time remains. This is not a heap bound; parts flush at
 * `d1PacedBackupPartMaxBytes` on page boundaries.
 */
export const d1PacedBackupTickByteBudget = 32 * 1024 * 1024

/**
 * Sunday UTC and operator-requested full-base nights use a larger wall
 * budget and per-table byte budget because the walk copies every row.
 * See docs/contributing/disaster-recovery/architecture.md for the measured budget.
 */
export const d1PacedBackupFullBaseRunTimeBudgetMs =
	4 * d1PacedBackupRunTimeBudgetMs
export const d1PacedBackupFullBaseTickByteBudget =
	4 * d1PacedBackupTickByteBudget

const pacedD1NightIsFullBase = Effect.fn(
	'd1-paced-backup.pacedD1NightIsFullBase',
)(function* (s3: DrBackupS3Client, day: string) {
	return (
		pacedD1ForcesFullBase(day) ||
		(yield* s3.head(pacedD1ForceFullBaseRequestKey(day))).exists
	)
})

const utf8Encoder = new TextEncoder()

function utf8ByteLength(text: string) {
	return utf8Encoder.encode(text).byteLength
}
type NightMeta = {
	schemaVersion: typeof pacedD1BackupSchemaVersion
	day: string
	databaseName: string
	databaseId: string
	startedAt: string
	prevDay: string | null
	prevManifestSha256: string | null
	schemaHash: string
	schemaStableDuringWalk: boolean
	timeTravelBookmark: string | null
	extras: PacedD1SchemaSnapshot['extras']
	sqliteSequence: PacedD1SchemaSnapshot['sqliteSequence']
	queries: number
	rowsRead: number
	d1RowsRead: number
	bytesOut: number
	queryMs: Array<number>
	wallStartedAtMs: number
	forceFullBase: boolean
}

type LaneProgress = {
	schemaVersion: typeof pacedD1BackupSchemaVersion
	day: string
	nextSourceIndex: number
}

type PrevIndexReader = PacedD1IndexReader & {
	/** Part to reopen at when resuming after the entries consumed so far. */
	resumePart: () => number
}

type PrevNight = {
	day: string
	manifest: PacedD1NightManifest
	manifestSha256: string
	indexLocation: 'sealed' | 'staging'
}

export type D1PacedBackupTickMode = 'nightly' | 'catch-up' | 'operator'

export type D1PacedBackupTickResult = {
	day: string
	mode: D1PacedBackupTickMode
	skipped: boolean
	reason?: string
	timeBudgetExhausted: boolean
	sourcesWorked: number
	tablesCompleted: number
	manifestsWritten: number
	nightsSealed: number
	bindingsMissing: number
}

export type D1PacedBackupWatchdogResult = {
	day: string
	skipped: boolean
	reason?: string
	incompleteSources: number
	missingSealedSources: number
	configuredSources: number
	expectedSealedDay: string
}

function formatUtcDay(date: Date) {
	return date.toISOString().slice(0, 10)
}

function utcDayMinus(day: string, daysBack: number) {
	const date = new Date(`${day}T00:00:00.000Z`)
	date.setUTCDate(date.getUTCDate() - daysBack)
	return date.toISOString().slice(0, 10)
}

function pacedD1StagingTableManifestKey(
	day: string,
	databaseName: string,
	table: string,
) {
	return `${pacedD1StagingPrefix(day, databaseName)}table-manifests/${encodeURIComponent(table)}.json`
}

function pacedD1LaneProgressKey(day: string) {
	return `staging/${day}/d1-paced/lane-progress.json`
}

/**
 * Tick-local writer: only the current part's lines live in memory. Callers
 * flush to staging part objects whenever `bufferedBytes` crosses
 * `d1PacedBackupPartMaxBytes` at a page boundary, then `clear()`.
 *
 * `finalize()` hashes only the residual buffer (normally empty after a flush).
 * Full table digests come from `finalizeTableParts` over part objects.
 */
function createTickTableWriter(): PacedD1TableArtifactWriter & {
	data: string
	index: string
	bufferedBytes: number
	isEmpty(): boolean
	clear(): void
} {
	const state = { data: '', index: '', dataBytes: 0, indexBytes: 0 }
	return {
		get data() {
			return state.data
		},
		get index() {
			return state.index
		},
		get bufferedBytes() {
			return state.dataBytes + state.indexBytes
		},
		isEmpty() {
			return state.dataBytes === 0 && state.indexBytes === 0
		},
		clear() {
			state.data = ''
			state.index = ''
			state.dataBytes = 0
			state.indexBytes = 0
		},
		appendData(line: string) {
			state.data += line
			state.dataBytes += utf8ByteLength(line)
		},
		appendIndex(line: string) {
			state.index += line
			state.indexBytes += utf8ByteLength(line)
		},
		finalize() {
			// Hash only the residual part buffer — never re-encode a multi-MB
			// accumulation. Callers must flush oversized buffers before this.
			return runEdge(
				Effect.gen(function* () {
					return {
						dataSha256: yield* legacy('sha256HexOfText', () =>
							sha256HexOfText(state.data),
						),
						indexSha256: yield* legacy('sha256HexOfText', () =>
							sha256HexOfText(state.index),
						),
					}
				}),
			)
		},
	}
}
const readTimeTravelBookmark = Effect.fn(
	'd1-paced-backup.readTimeTravelBookmark',
)(function* (db: D1Database): Effect.fn.Return<string | null, unknown> {
	const tried = yield* Effect.gen(function* () {
		if (typeof db.withSession !== 'function')
			return { done: true as const, value: null }
		const session = db.withSession()
		// Workers return null from getBookmark() until the session has run a
		// query; a cheap SELECT materializes the bookmark for the night meta.
		yield* d1('d1-paced-backup.readTimeTravelBookmark', () =>
			session.prepare('SELECT 1 AS ok').first(),
		)
		const bookmark = session.getBookmark()
		return {
			done: true as const,
			value:
				typeof bookmark === 'string' && bookmark.trim().length > 0
					? bookmark
					: null,
		}
	}).pipe(
		recoverThrown(() =>
			Effect.sync(() => {
				return { done: true as const, value: null }
			}),
		),
	)
	return tried.value
})

const flushTablePart = Effect.fn('d1-paced-backup.flushTablePart')(
	function* (input: {
		s3: DrBackupS3Client
		day: string
		databaseName: string
		table: string
		partIndex: number
		data: string
		index: string
	}) {
		yield* Effect.all(
			[
				input.s3.put(
					pacedD1StagingDataPartKey(
						input.day,
						input.databaseName,
						input.table,
						input.partIndex,
					),
					input.data,
					{ contentType: 'text/tab-separated-values' },
				),
				input.s3.put(
					pacedD1StagingIndexPartKey(
						input.day,
						input.databaseName,
						input.table,
						input.partIndex,
					),
					input.index,
					{ contentType: 'text/tab-separated-values' },
				),
			],
			{ concurrency: 'unbounded' },
		)
	},
)

/**
 * Hash part files into a staging parts-pointer. Always keeps parts only —
 * never assembles a monolithic TSV (that doubled peak memory and OOMed
 * catch-up/seal ticks on large APP/AUDIT tables).
 */
const finalizeTableParts = Effect.fn('d1-paced-backup.finalizeTableParts')(
	function* (input: {
		s3: DrBackupS3Client
		day: string
		databaseName: string
		table: string
		partCount: number
	}): Effect.fn.Return<{ dataSha256: string; indexSha256: string }, unknown> {
		if (input.partCount <= 0) {
			yield* Effect.all(
				[
					input.s3.put(
						pacedD1StagingDataKey(input.day, input.databaseName, input.table),
						'',
						{ contentType: 'text/tab-separated-values' },
					),
					input.s3.put(
						pacedD1StagingIndexKey(input.day, input.databaseName, input.table),
						'',
						{ contentType: 'text/tab-separated-values' },
					),
				],
				{ concurrency: 'unbounded' },
			)
			const empty = yield* legacy('sha256HexOfText', () => sha256HexOfText(''))
			return { dataSha256: empty, indexSha256: empty }
		}

		const dataPartDigests: Array<string> = []
		const indexPartDigests: Array<string> = []

		for (let partIndex = 0; partIndex < input.partCount; partIndex += 1) {
			// Sequential fetches: one part body in memory at a time.
			const dataBytes = yield* input.s3.getBytes(
				pacedD1StagingDataPartKey(
					input.day,
					input.databaseName,
					input.table,
					partIndex,
				),
			)
			if (!dataBytes) {
				throw new Error(
					`paced D1 missing staging data part ${partIndex} for ${input.databaseName}.${input.table}`,
				)
			}
			dataPartDigests.push(
				yield* legacy('sha256HexOfBytes', () => sha256HexOfBytes(dataBytes)),
			)

			const indexBytes = yield* input.s3.getBytes(
				pacedD1StagingIndexPartKey(
					input.day,
					input.databaseName,
					input.table,
					partIndex,
				),
			)
			if (!indexBytes) {
				throw new Error(
					`paced D1 missing staging index part ${partIndex} for ${input.databaseName}.${input.table}`,
				)
			}
			indexPartDigests.push(
				yield* legacy('sha256HexOfBytes', () => sha256HexOfBytes(indexBytes)),
			)
		}

		const dataSha256 = yield* legacy('sha256HexOfText', () =>
			sha256HexOfText(`${dataPartDigests.join('\n')}\n`),
		)
		const indexSha256 = yield* legacy('sha256HexOfText', () =>
			sha256HexOfText(`${indexPartDigests.join('\n')}\n`),
		)
		const pointer = `${JSON.stringify({
			schemaVersion: pacedD1BackupSchemaVersion,
			kind: 'paced-d1-parts',
			partCount: input.partCount,
			dataSha256,
			indexSha256,
			dataPartDigests,
			indexPartDigests,
		})}\n`
		yield* Effect.all(
			[
				input.s3.put(
					pacedD1StagingDataKey(input.day, input.databaseName, input.table),
					pointer,
					{ contentType: 'application/json' },
				),
				input.s3.put(
					pacedD1StagingIndexKey(input.day, input.databaseName, input.table),
					pointer,
					{ contentType: 'application/json' },
				),
			],
			{ concurrency: 'unbounded' },
		)
		return { dataSha256, indexSha256 }
	},
)

const loadPreviousNight = Effect.fn('d1-paced-backup.loadPreviousNight')(
	function* (input: {
		s3: DrBackupS3Client
		source: PacedD1SourceConfig
		day: string
	}): Effect.fn.Return<PrevNight | null, unknown> {
		const prevDay = utcDayMinus(input.day, 1)
		const tier = pacedD1RetentionTierForDay(prevDay)
		const sealedKey = pacedD1SealedManifestKey(tier, input.source.id, prevDay)
		const sealed = yield* input.s3.getText(sealedKey)
		if (sealed) {
			const tried2 = yield* Effect.gen(function* () {
				const manifest = parsePacedD1NightManifest(JSON.parse(sealed.text))
				return {
					done: true as const,
					value: {
						day: prevDay,
						manifest,
						manifestSha256: yield* legacy('sha256HexOfText', () =>
							sha256HexOfText(sealed.text),
						),
						indexLocation: 'sealed' as const,
					},
				}
			}).pipe(recoverThrown(() => Effect.succeed({ done: false as const })))
			if (tried2.done) return tried2.value
		}
		const staging = yield* input.s3.getText(
			pacedD1StagingManifestKey(prevDay, input.source.name),
		)
		if (!staging) return null
		const tried3 = yield* Effect.gen(function* () {
			const manifest = parsePacedD1NightManifest(JSON.parse(staging.text))
			return {
				done: true as const,
				value: {
					day: prevDay,
					manifest,
					manifestSha256: yield* legacy('sha256HexOfText', () =>
						sha256HexOfText(staging.text),
					),
					indexLocation: 'staging' as const,
				},
			}
		}).pipe(
			recoverThrown(() =>
				Effect.sync(() => {
					return { done: true as const, value: null }
				}),
			),
		)
		return tried3.value
	},
)

/**
 * Reads the previous night's multipart index one part at a time, starting
 * at the saved part on resume.
 */
function createPartsIndexReader(input: {
	s3: DrBackupS3Client
	partCount: number
	startPart: number
	partKey: (partIndex: number) => string
	label: string
}): PrevIndexReader {
	let partIndex = Math.min(input.startPart, input.partCount)
	let partLoaded = false
	let lines: Array<string> = []
	let lineIndex = 0
	let cur: PacedD1IndexEntry | null = null
	let done = partIndex >= input.partCount

	const refill = Effect.fnUntraced(function* () {
		while (lineIndex >= lines.length && partIndex < input.partCount) {
			const bytes = yield* input.s3.getBytes(input.partKey(partIndex))
			if (!bytes) {
				throw new Error(
					`paced D1 missing index part ${partIndex} for ${input.label}`,
				)
			}
			partIndex += 1
			partLoaded = true
			const text = new TextDecoder().decode(bytes)
			lines = text.length === 0 ? [] : text.replace(/\n$/, '').split('\n')
			lineIndex = 0
		}
		if (lineIndex >= lines.length && partIndex >= input.partCount) {
			done = true
		}
	})

	const peek = Effect.fnUntraced(function* () {
		if (cur || done) return cur
		yield* refill()
		if (done || lineIndex >= lines.length) {
			done = true
			return null
		}
		cur = parsePacedD1IndexLine(lines[lineIndex++]!)
		return cur
	})

	return {
		peek: () => runEdge(peek()),
		take() {
			const value = cur
			if (!value) throw new Error('paced D1 index reader take() without peek')
			cur = null
			return value
		},
		// Every entry before the loaded part was consumed, so a resume after
		// the current cursor can start reading at that part.
		resumePart() {
			return partLoaded ? partIndex - 1 : partIndex
		},
	}
}

const openPrevIndex = Effect.fn('d1-paced-backup.openPrevIndex')(
	function* (input: {
		s3: DrBackupS3Client
		source: PacedD1SourceConfig
		prev: PrevNight
		table: string
		startPart: number
	}): Effect.fn.Return<PrevIndexReader, unknown> {
		const tier = pacedD1RetentionTierForDay(input.prev.day)
		const key =
			input.prev.indexLocation === 'sealed'
				? pacedD1SealedIndexKey(
						tier,
						input.source.id,
						input.prev.day,
						input.table,
					)
				: pacedD1StagingIndexKey(input.prev.day, input.source.name, input.table)
		const text = yield* input.s3.getText(key)
		const body = text?.text ?? ''
		const pointer = parsePacedD1PartsPointer(body)
		if (pointer) {
			const label = `${input.source.name}.${input.table}`
			if (input.prev.indexLocation === 'sealed') {
				return createPartsIndexReader({
					s3: input.s3,
					partCount: pointer.partCount,
					startPart: input.startPart,
					label,
					partKey: (partIndex) =>
						pacedD1SealedIndexPartKey(
							tier,
							input.source.id,
							input.prev.day,
							input.table,
							partIndex,
						),
				})
			}
			return createPartsIndexReader({
				s3: input.s3,
				partCount: pointer.partCount,
				startPart: input.startPart,
				label,
				partKey: (partIndex) =>
					pacedD1StagingIndexPartKey(
						input.prev.day,
						input.source.name,
						input.table,
						partIndex,
					),
			})
		}
		return { ...createMemoryPacedD1IndexReader(body), resumePart: () => 0 }
	},
)

const loadOrCreateNightMeta = Effect.fn(
	'd1-paced-backup.loadOrCreateNightMeta',
)(function* (input: {
	s3: DrBackupS3Client
	source: PacedD1SourceConfig
	db: D1Database
	day: string
	now: Date
	prev: PrevNight | null
	schema: PacedD1SchemaSnapshot
}): Effect.fn.Return<NightMeta, unknown> {
	const key = pacedD1StagingNightMetaKey(input.day, input.source.name)
	const existing = yield* input.s3.getText(key)
	if (existing) {
		const parsed = JSON.parse(existing.text) as NightMeta
		if (
			parsed.schemaVersion === pacedD1BackupSchemaVersion &&
			parsed.day === input.day &&
			parsed.databaseName === input.source.name
		) {
			if (parsed.schemaHash !== input.schema.schemaHash) {
				parsed.schemaStableDuringWalk = false
			}
			parsed.forceFullBase = parsed.forceFullBase === true
			return parsed
		}
	}
	const meta: NightMeta = {
		schemaVersion: pacedD1BackupSchemaVersion,
		day: input.day,
		databaseName: input.source.name,
		databaseId: input.source.id,
		startedAt: input.now.toISOString(),
		prevDay: input.prev?.day ?? null,
		prevManifestSha256: input.prev?.manifestSha256 ?? null,
		schemaHash: input.schema.schemaHash,
		schemaStableDuringWalk: true,
		timeTravelBookmark: yield* readTimeTravelBookmark(input.db),
		extras: input.schema.extras,
		sqliteSequence: input.schema.sqliteSequence,
		queries: 0,
		rowsRead: 0,
		d1RowsRead: 0,
		bytesOut: 0,
		queryMs: [],
		wallStartedAtMs: yield* Clock.currentTimeMillis,
		forceFullBase:
			(yield* input.s3.getText(pacedD1ForceFullBaseRequestKey(input.day))) !==
			null,
	}
	yield* input.s3.put(key, `${JSON.stringify(meta)}\n`, {
		contentType: 'application/json',
	})
	return meta
})

const persistNightMeta = Effect.fn('d1-paced-backup.persistNightMeta')(
	function* (s3: DrBackupS3Client, meta: NightMeta) {
		yield* s3.put(
			pacedD1StagingNightMetaKey(meta.day, meta.databaseName),
			`${JSON.stringify(meta)}\n`,
			{ contentType: 'application/json' },
		)
	},
)

const loadProgress = Effect.fn('d1-paced-backup.loadProgress')(function* (
	s3: DrBackupS3Client,
	day: string,
	databaseName: string,
): Effect.fn.Return<PacedD1ProgressCursor | null, unknown> {
	const raw = yield* s3.getText(pacedD1StagingProgressKey(day, databaseName))
	if (!raw) return null
	const tried4 = yield* Effect.sync(() => {
		return {
			done: true as const,
			value: parsePacedD1ProgressCursor(JSON.parse(raw.text)),
		}
	}).pipe(
		recoverThrown(() =>
			Effect.sync(() => {
				return { done: true as const, value: null }
			}),
		),
	)
	return tried4.value
})

const persistProgress = Effect.fn('d1-paced-backup.persistProgress')(function* (
	s3: DrBackupS3Client,
	progress: PacedD1ProgressCursor,
) {
	yield* s3.put(
		pacedD1StagingProgressKey(progress.day, progress.databaseName),
		`${JSON.stringify(progress)}\n`,
		{ contentType: 'application/json' },
	)
})

const clearProgress = Effect.fn('d1-paced-backup.clearProgress')(function* (
	s3: DrBackupS3Client,
	day: string,
	databaseName: string,
) {
	// Staging is mutable; overwrite progress with a tombstone-free delete via
	// empty object is not available on the S3 helper — leave key absent by
	// writing a terminal marker only when replaced by manifest. Callers stop
	// reading progress once the staging manifest exists.
	yield* s3.put(
		pacedD1StagingProgressKey(day, databaseName),
		`${JSON.stringify({ cleared: true, day, databaseName })}\n`,
		{ contentType: 'application/json' },
	)
})

const loadLaneProgress = Effect.fn('d1-paced-backup.loadLaneProgress')(
	function* (
		s3: DrBackupS3Client,
		day: string,
	): Effect.fn.Return<LaneProgress, unknown> {
		const raw = yield* s3.getText(pacedD1LaneProgressKey(day))
		if (raw) {
			const tried5 = yield* Effect.sync(() => {
				const parsed = JSON.parse(raw.text) as LaneProgress
				if (
					parsed.schemaVersion === pacedD1BackupSchemaVersion &&
					parsed.day === day &&
					Number.isSafeInteger(parsed.nextSourceIndex)
				) {
					return { done: true as const, value: parsed }
				}
				return { done: false as const }
			}).pipe(recoverThrown(() => Effect.succeed({ done: false as const })))
			if (tried5.done) return tried5.value
		}
		return {
			schemaVersion: pacedD1BackupSchemaVersion,
			day,
			nextSourceIndex: 0,
		}
	},
)

const persistLaneProgress = Effect.fn('d1-paced-backup.persistLaneProgress')(
	function* (s3: DrBackupS3Client, lane: LaneProgress) {
		yield* s3.put(
			pacedD1LaneProgressKey(lane.day),
			`${JSON.stringify(lane)}\n`,
			{
				contentType: 'application/json',
			},
		)
	},
)

const sourceHasManifest = Effect.fn('d1-paced-backup.sourceHasManifest')(
	function* (s3: DrBackupS3Client, day: string, databaseName: string) {
		const head = yield* s3.head(pacedD1StagingManifestKey(day, databaseName))
		return head.exists
	},
)

/** Crashed mid-flight: progress or night-meta without a finished manifest. */
const sourceHasInProgressWork = Effect.fn(
	'd1-paced-backup.sourceHasInProgressWork',
)(function* (s3: DrBackupS3Client, day: string, databaseName: string) {
	if (yield* sourceHasManifest(s3, day, databaseName)) return false
	const progress = yield* s3.head(pacedD1StagingProgressKey(day, databaseName))
	const meta = yield* s3.head(pacedD1StagingNightMetaKey(day, databaseName))
	return progress.exists || meta.exists
})

const sourceNeedsManifest = Effect.fn('d1-paced-backup.sourceNeedsManifest')(
	function* (s3: DrBackupS3Client, day: string, databaseName: string) {
		return !(yield* sourceHasManifest(s3, day, databaseName))
	},
)

const sourceNeedsSeal = Effect.fn('d1-paced-backup.sourceNeedsSeal')(function* (
	s3: DrBackupS3Client,
	source: PacedD1SourceConfig,
	day: string,
) {
	if (!(yield* sourceHasManifest(s3, day, source.name))) return false
	return !(yield* sourceHasSealedManifest(s3, source, day))
})

/**
 * Oldest unfinished night first: crashed mid-walk, staging without seal, then
 * today when any bound source still lacks a staging manifest. Catch-up must
 * reseal failed seals — staging alone is not "done".
 */
const findStrandedPacedDay = Effect.fn('d1-paced-backup.findStrandedPacedDay')(
	function* (input: {
		s3: DrBackupS3Client
		today: string
		lookbackDays: number
		sources: Array<PacedD1SourceConfig>
		env: Env
	}): Effect.fn.Return<string | null, unknown> {
		for (let offset = input.lookbackDays; offset >= 1; offset -= 1) {
			const candidate = utcDayMinus(input.today, offset)
			for (const source of input.sources) {
				if (!resolvePacedD1Binding(input.env, source.binding)) continue
				if (yield* sourceHasInProgressWork(input.s3, candidate, source.name)) {
					return candidate
				}
				if (yield* sourceNeedsSeal(input.s3, source, candidate)) {
					return candidate
				}
			}
		}
		for (const source of input.sources) {
			if (!resolvePacedD1Binding(input.env, source.binding)) continue
			if (yield* sourceNeedsManifest(input.s3, input.today, source.name)) {
				return input.today
			}
			if (yield* sourceNeedsSeal(input.s3, source, input.today)) {
				return input.today
			}
		}
		return null
	},
)

function createInitialProgress(input: {
	day: string
	source: PacedD1SourceConfig
	schema: PacedD1SchemaSnapshot
	now: Date
	prev: PrevNight | null
}): PacedD1ProgressCursor {
	return {
		schemaVersion: pacedD1BackupSchemaVersion,
		day: input.day,
		databaseName: input.source.name,
		databaseId: input.source.id,
		retentionTier: pacedD1RetentionTierForDay(input.day),
		startedAt: input.now.toISOString(),
		prevDay: input.prev?.day ?? null,
		prevManifestSha256: input.prev?.manifestSha256 ?? null,
		schemaHash: input.schema.schemaHash,
		completedTables: [],
		currentTable: null,
		lastRowid: null,
		pageSize: 50,
		partialUpserts: 0,
		partialDeletes: 0,
		partialCount: 0,
		partialChecksum: '0000000000000000',
		revision: 0,
		partCount: 0,
		prevIndexPart: 0,
	}
}

const finalizeSourceNight = Effect.fn('d1-paced-backup.finalizeSourceNight')(
	function* (input: {
		s3: DrBackupS3Client
		source: PacedD1SourceConfig
		day: string
		schema: PacedD1SchemaSnapshot
		meta: NightMeta
		progress: PacedD1ProgressCursor
		startedAtMs?: number
		timeBudgetMs?: number
	}): Effect.fn.Return<{ sealed: boolean }, unknown> {
		const tables: Record<string, PacedD1TableManifest> = {}
		for (const tableName of input.progress.completedTables) {
			const raw = yield* input.s3.getText(
				pacedD1StagingTableManifestKey(input.day, input.source.name, tableName),
			)
			if (!raw) {
				throw new Error(
					`paced D1 missing table manifest for ${input.source.name}.${tableName}`,
				)
			}
			tables[tableName] = JSON.parse(raw.text) as PacedD1TableManifest
		}
		const wallMs = Math.max(
			1,
			(yield* Clock.currentTimeMillis) - input.meta.wallStartedAtMs,
		)
		const clockMs = yield* Clock.currentTimeMillis
		const { manifest } = yield* legacy('buildPacedD1NightManifest', () =>
			buildPacedD1NightManifest({
				databaseName: input.source.name,
				databaseId: input.source.id,
				day: input.day,
				startedAt: input.meta.startedAt,
				finishedAt: new Date(clockMs).toISOString(),
				prevDay: input.meta.prevDay,
				prevManifestSha256: input.meta.prevManifestSha256,
				schema: {
					...input.schema,
					extras: input.meta.extras,
					sqliteSequence: input.meta.sqliteSequence,
					schemaHash: input.meta.schemaHash,
				},
				schemaStableDuringWalk: input.meta.schemaStableDuringWalk,
				timeTravelBookmark: input.meta.timeTravelBookmark,
				tables,
				stats: summarizePacedQueryMs(input.meta.queryMs, wallMs, {
					queries: input.meta.queries,
					rowsRead: input.meta.rowsRead,
					d1RowsRead: input.meta.d1RowsRead,
					bytesOut: input.meta.bytesOut,
				}),
				shadow: true,
			}),
		)
		yield* input.s3.put(
			pacedD1StagingManifestKey(input.day, input.source.name),
			`${JSON.stringify(manifest, null, 1)}\n`,
			{ contentType: 'application/json' },
		)
		yield* clearProgress(input.s3, input.day, input.source.name)
		const sealed = yield* sealPacedD1SourceNight({
			s3: input.s3,
			source: input.source,
			day: input.day,
			manifest,
			startedAtMs: input.startedAtMs ?? input.meta.wallStartedAtMs,
			timeBudgetMs: input.timeBudgetMs,
		})
		return { sealed: sealed.complete }
	},
)

const sourceHasSealedManifest = Effect.fn(
	'd1-paced-backup.sourceHasSealedManifest',
)(function* (s3: DrBackupS3Client, source: PacedD1SourceConfig, day: string) {
	const tier = pacedD1RetentionTierForDay(day)
	const head = yield* s3.head(pacedD1SealedManifestKey(tier, source.id, day))
	return head.exists
})

const ensureSourceSealed = Effect.fn('d1-paced-backup.ensureSourceSealed')(
	function* (input: {
		s3: DrBackupS3Client
		source: PacedD1SourceConfig
		day: string
		startedAtMs?: number
		timeBudgetMs?: number
	}): Effect.fn.Return<boolean, unknown> {
		if (yield* sourceHasSealedManifest(input.s3, input.source, input.day)) {
			return false
		}
		if (!(yield* sourceHasManifest(input.s3, input.day, input.source.name))) {
			return false
		}
		const sealed = yield* sealPacedD1SourceNight({
			s3: input.s3,
			source: input.source,
			day: input.day,
			startedAtMs: input.startedAtMs,
			timeBudgetMs: input.timeBudgetMs,
		})
		return sealed.complete
	},
)

const workSourceTick = Effect.fn('d1-paced-backup.workSourceTick')(
	function* (input: {
		env: Env
		s3: DrBackupS3Client
		source: PacedD1SourceConfig
		db: D1Database
		day: string
		now: Date
		startedAtMs: number
		timeBudgetMs: number
		walkerOpts?: Partial<PacedD1WalkerOptions>
		partMaxBytes?: number
		tickByteBudget: number
	}): Effect.fn.Return<
		{
			timeBudgetExhausted: boolean
			tablesCompleted: number
			manifestWritten: boolean
			nightSealed: boolean
		},
		unknown
	> {
		let tablesCompleted = 0
		let manifestWritten = false
		let nightSealed = false
		if (yield* sourceHasManifest(input.s3, input.day, input.source.name)) {
			nightSealed = yield* ensureSourceSealed({
				s3: input.s3,
				source: input.source,
				day: input.day,
				startedAtMs: input.startedAtMs,
				timeBudgetMs: input.timeBudgetMs,
			})
			return {
				timeBudgetExhausted: !nightSealed,
				tablesCompleted,
				manifestWritten,
				nightSealed,
			}
		}

		const schema = yield* legacy('discoverPacedD1Schema', () =>
			discoverPacedD1Schema(input.db as PacedD1Database),
		)
		const prev = yield* loadPreviousNight({
			s3: input.s3,
			source: input.source,
			day: input.day,
		})
		const meta = yield* loadOrCreateNightMeta({
			s3: input.s3,
			source: input.source,
			db: input.db,
			day: input.day,
			now: input.now,
			prev,
			schema,
		})
		let progress =
			(yield* loadProgress(input.s3, input.day, input.source.name)) ??
			createInitialProgress({
				day: input.day,
				source: input.source,
				schema,
				now: input.now,
				prev,
			})

		const remainingTables = schema.tables.filter(
			(table) => !progress.completedTables.includes(table.name),
		)

		const pickNext = (): PacedD1DiscoveredTable | null => {
			if (progress.currentTable) {
				return (
					remainingTables.find(
						(table) => table.name === progress.currentTable,
					) ?? null
				)
			}
			return remainingTables[0] ?? null
		}

		while (true) {
			const budgetLeft =
				input.timeBudgetMs -
				((yield* Clock.currentTimeMillis) - input.startedAtMs)
			if (budgetLeft <= 0) {
				yield* persistProgress(input.s3, progress)
				yield* persistNightMeta(input.s3, meta)
				return {
					timeBudgetExhausted: true,
					tablesCompleted,
					manifestWritten,
					nightSealed,
				}
			}

			const table = pickNext()
			if (!table) {
				const finalized = yield* finalizeSourceNight({
					s3: input.s3,
					source: input.source,
					day: input.day,
					schema,
					meta,
					progress,
					startedAtMs: input.startedAtMs,
					timeBudgetMs: input.timeBudgetMs,
				})
				manifestWritten = true
				nightSealed = finalized.sealed
				return {
					timeBudgetExhausted: !finalized.sealed,
					tablesCompleted,
					manifestWritten,
					nightSealed,
				}
			}

			// Table manifest is the commit point for a finished table. If a prior
			// tick wrote it and then died before advancing progress, adopt it.
			const existingTableManifest = yield* input.s3.head(
				pacedD1StagingTableManifestKey(
					input.day,
					input.source.name,
					table.name,
				),
			)
			if (existingTableManifest.exists) {
				progress = {
					...progress,
					completedTables: [...progress.completedTables, table.name],
					currentTable: null,
					lastRowid: null,
					partialUpserts: 0,
					partialDeletes: 0,
					partialCount: 0,
					partialChecksum: '0000000000000000',
					partCount: 0,
					prevIndexPart: 0,
					revision: progress.revision + 1,
				}
				const idx = remainingTables.findIndex(
					(entry) => entry.name === table.name,
				)
				if (idx >= 0) remainingTables.splice(idx, 1)
				tablesCompleted += 1
				yield* persistProgress(input.s3, progress)
				yield* persistNightMeta(input.s3, meta)
				continue
			}

			const prevTable = prev?.manifest.tables[table.name]
			const mode = resolvePacedD1TableMode({
				day: input.day,
				tableSchemaHash: table.schemaHash,
				prevSchemaHash: prevTable?.schemaHash,
				forceFullBase: meta.forceFullBase,
			})

			// Mid-table resume: lastRowid set. Walk-complete-pending-finalize:
			// currentTable set, lastRowid null, partCount > 0 (before-finalize
			// flushed trailing deletes; must not re-walk or those D lines duplicate).
			const sameTable = progress.currentTable === table.name
			const walkCompletePendingFinalize =
				sameTable && progress.lastRowid === null && progress.partCount > 0
			const resuming = sameTable && progress.lastRowid !== null
			let partCount = sameTable ? progress.partCount : 0
			const writer = createTickTableWriter()
			const resumePrevIndexPart = resuming ? progress.prevIndexPart : 0
			let prevIndex: PrevIndexReader | null = null
			const prevIndexPart = () => prevIndex?.resumePart() ?? resumePrevIndexPart
			let tickBytesFlushed = 0
			let stopForByteBudget = false
			const partMaxBytes = input.partMaxBytes ?? d1PacedBackupPartMaxBytes
			const tickByteBudget = input.tickByteBudget

			const flushBufferedPart = Effect.fnUntraced(function* (
				cursor: {
					lastRowid: number | null
					pageSize: number
					count: number
					checksum: string
					upserts: number
					deletes: number
				},
				persistMode: 'resume' | 'walk-complete',
			) {
				if (writer.isEmpty()) return
				// Single oversized row: still flush alone so the buffer clears.
				const partBytes = writer.bufferedBytes
				yield* flushTablePart({
					s3: input.s3,
					day: input.day,
					databaseName: input.source.name,
					table: table.name,
					partIndex: partCount,
					data: writer.data,
					index: writer.index,
				})
				partCount += 1
				tickBytesFlushed += partBytes
				writer.clear()
				// Persist after every part. Mid-walk keeps lastRowid for resume.
				// before-finalize clears lastRowid so a crash cannot re-emit the
				// trailing delete lines already in this part.
				progress = {
					...progress,
					currentTable: table.name,
					lastRowid: persistMode === 'walk-complete' ? null : cursor.lastRowid,
					pageSize: cursor.pageSize,
					partialCount: cursor.count,
					partialChecksum: cursor.checksum,
					partialUpserts: cursor.upserts,
					partialDeletes: cursor.deletes,
					partCount,
					prevIndexPart: persistMode === 'walk-complete' ? 0 : prevIndexPart(),
					revision: progress.revision + 1,
				}
				yield* persistProgress(input.s3, progress)
				yield* persistNightMeta(input.s3, meta)
				if (tickBytesFlushed >= tickByteBudget) {
					stopForByteBudget = true
				}
			})

			if (walkCompletePendingFinalize) {
				const hashes = yield* finalizeTableParts({
					s3: input.s3,
					day: input.day,
					databaseName: input.source.name,
					table: table.name,
					partCount,
				})
				const selCols = ['__rowid', ...table.cols]
				const tableManifest: PacedD1TableManifest = {
					mode,
					schemaHash: table.schemaHash,
					sql: table.sql,
					cols: selCols,
					pk: ['rowid'],
					declaredPk: table.declaredPk,
					count: progress.partialCount,
					checksum: progress.partialChecksum,
					upserts: progress.partialUpserts,
					deletes: progress.partialDeletes,
					dataSha256: hashes.dataSha256,
					indexSha256: hashes.indexSha256,
				}
				yield* input.s3.put(
					pacedD1StagingTableManifestKey(
						input.day,
						input.source.name,
						table.name,
					),
					`${JSON.stringify(tableManifest)}\n`,
					{ contentType: 'application/json' },
				)
				progress = {
					...progress,
					completedTables: [...progress.completedTables, table.name],
					currentTable: null,
					lastRowid: null,
					partialUpserts: 0,
					partialDeletes: 0,
					partialCount: 0,
					partialChecksum: '0000000000000000',
					partCount: 0,
					prevIndexPart: 0,
					revision: progress.revision + 1,
				}
				const idx = remainingTables.findIndex(
					(entry) => entry.name === table.name,
				)
				if (idx >= 0) remainingTables.splice(idx, 1)
				tablesCompleted += 1
				yield* persistProgress(input.s3, progress)
				yield* persistNightMeta(input.s3, meta)
				continue
			}

			const hostWalkerOpts = input.walkerOpts ?? {}
			const result = yield* legacy('walkPacedD1Table', () =>
				walkPacedD1Table({
					db: input.db as PacedD1Database,
					table,
					mode,
					prev:
						mode === 'delta' && prevTable
							? {
									schemaHash: prevTable.schemaHash,
									openIndex: () =>
										runEdge(
											openPrevIndex({
												s3: input.s3,
												source: input.source,
												prev: prev!,
												table: table.name,
												startPart: resumePrevIndexPart,
											}).pipe(
												Effect.tap((reader) =>
													Effect.sync(() => {
														prevIndex = reader
													}),
												),
											),
										),
								}
							: null,
					writer,
					startAfterRowid: resuming ? progress.lastRowid : null,
					initialPageSize: sameTable ? progress.pageSize : undefined,
					partial: resuming
						? {
								count: progress.partialCount,
								checksum: progress.partialChecksum,
								upserts: progress.partialUpserts,
								deletes: progress.partialDeletes,
							}
						: undefined,
					opts: {
						...hostWalkerOpts,
						budgetMs: hostWalkerOpts.budgetMs ?? budgetLeft,
						budgetBytes: hostWalkerOpts.budgetBytes ?? tickByteBudget,
						shouldStop: () =>
							stopForByteBudget || hostWalkerOpts.shouldStop?.() === true,
						onPage: (info) =>
							runEdge(
								Effect.gen(function* () {
									const hostOnPage = hostWalkerOpts.onPage?.(info)
									if (hostOnPage) {
										yield* legacy('walkerOpts.onPage', () => hostOnPage)
									}
									const overCap = writer.bufferedBytes >= partMaxBytes
									const beforeFinalize = info.phase === 'before-finalize'
									if (!overCap && !beforeFinalize) return
									if (writer.isEmpty()) return
									if (beforeFinalize) {
										yield* flushBufferedPart(info, 'walk-complete')
										return
									}
									if (info.lastRowid !== null) {
										yield* flushBufferedPart(info, 'resume')
										return
									}
									// Empty-table / no-rowid mid-cap edge: flush bytes, then
									// mark walk-complete so resume does not reset partCount.
									yield* flushBufferedPart(info, 'walk-complete')
								}),
							),
					},
				}),
			)

			meta.queries += result.queries
			meta.rowsRead += result.rowsRead
			meta.d1RowsRead += result.d1RowsRead
			meta.bytesOut += result.bytesOut
			meta.queryMs.push(...result.queryMs)

			if (!writer.isEmpty()) {
				yield* flushBufferedPart(
					result.done
						? {
								lastRowid: null,
								pageSize: progress.pageSize,
								count: result.manifest.count,
								checksum: result.manifest.checksum,
								upserts: result.manifest.upserts,
								deletes: result.manifest.deletes,
							}
						: {
								lastRowid: result.lastRowid,
								pageSize: result.pageSize,
								count: result.count,
								checksum: result.checksum,
								upserts: result.upserts,
								deletes: result.deletes,
							},
					result.done ? 'walk-complete' : 'resume',
				)
			}

			if (!result.done) {
				// Part files are written first (same part index is overwritten on
				// retry). Progress is the resume commit point and must land after.
				progress = {
					...progress,
					currentTable: table.name,
					lastRowid: result.lastRowid,
					pageSize: result.pageSize,
					partialCount: result.count,
					partialChecksum: result.checksum,
					partialUpserts: result.upserts,
					partialDeletes: result.deletes,
					partCount,
					prevIndexPart: prevIndexPart(),
					revision: progress.revision + 1,
				}
				yield* persistProgress(input.s3, progress)
				yield* persistNightMeta(input.s3, meta)
				return {
					timeBudgetExhausted: true,
					tablesCompleted,
					manifestWritten,
					nightSealed,
				}
			}

			const hashes = yield* finalizeTableParts({
				s3: input.s3,
				day: input.day,
				databaseName: input.source.name,
				table: table.name,
				partCount,
			})
			const tableManifest: PacedD1TableManifest = {
				...result.manifest,
				dataSha256: hashes.dataSha256,
				indexSha256: hashes.indexSha256,
			}
			yield* input.s3.put(
				pacedD1StagingTableManifestKey(
					input.day,
					input.source.name,
					table.name,
				),
				`${JSON.stringify(tableManifest)}\n`,
				{ contentType: 'application/json' },
			)
			progress = {
				...progress,
				completedTables: [...progress.completedTables, table.name],
				currentTable: null,
				lastRowid: null,
				partialUpserts: 0,
				partialDeletes: 0,
				partialCount: 0,
				partialChecksum: '0000000000000000',
				partCount: 0,
				prevIndexPart: 0,
				revision: progress.revision + 1,
			}
			// Drop finished table from the local remaining list.
			const idx = remainingTables.findIndex(
				(entry) => entry.name === table.name,
			)
			if (idx >= 0) remainingTables.splice(idx, 1)
			tablesCompleted += 1
			yield* persistProgress(input.s3, progress)
			yield* persistNightMeta(input.s3, meta)
		}
	},
)

export const runD1PacedBackupTick = Effect.fn(
	'd1-paced-backup.runD1PacedBackupTick',
)(function* (input: {
	env: Env
	now: Date
	s3?: DrBackupS3Client
	day?: string
	timeBudgetMs?: number
	walkerOpts?: Partial<PacedD1WalkerOptions>
	/** Test override for mid-tick part flush threshold (UTF-8 bytes). */
	partMaxBytes?: number
	/** Test override for soft per-tick emitted-byte budget. */
	tickByteBudget?: number
}): Effect.fn.Return<D1PacedBackupTickResult, unknown> {
	const now = input.now
	const today = formatUtcDay(now)
	const mode: D1PacedBackupTickMode =
		input.day !== undefined
			? 'operator'
			: shouldRunD1PacedBackupCron(now)
				? 'nightly'
				: 'catch-up'
	let day = input.day ?? today
	const empty = (reason: string): D1PacedBackupTickResult => ({
		day,
		mode,
		skipped: true,
		reason,
		timeBudgetExhausted: false,
		sourcesWorked: 0,
		tablesCompleted: 0,
		manifestsWritten: 0,
		nightsSealed: 0,
		bindingsMissing: 0,
	})

	if (mode === 'catch-up' && !shouldRunD1PacedBackupCatchUpCron(now)) {
		return empty('outside-nightly-window')
	}
	if (!isD1PacedBackupConfigured(input.env)) {
		return empty('not-configured')
	}
	const config = readDrBackupS3Config(input.env)
	if (!config) return empty('not-configured')

	const tried6 = yield* Effect.sync(() => {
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
	if (tried6.done) return tried6.value
	let sources: Array<PacedD1SourceConfig> = tried6.value
	if (sources.length === 0) {
		return empty('sources-unset')
	}

	const lease = yield* claimD1PacedBackupLease(input.env.APP_DB)
	if (!lease) return empty('lease-held')
	const s3 = guardDrBackupS3Writes(
		input.s3 ?? createDrBackupS3Client(config),
		lease,
	)
	const tickExit = yield* Effect.exit(
		Effect.gen(function* () {
			if (mode === 'nightly' || mode === 'catch-up') {
				const stranded = yield* findStrandedPacedDay({
					s3,
					today,
					lookbackDays: d1PacedBackupCatchUpLookbackDays,
					sources,
					env: input.env,
				})
				if (stranded) {
					day = stranded
				} else if (mode === 'catch-up') {
					return empty('no-stranded-day')
				}
			}

			const fullBaseNight = yield* pacedD1NightIsFullBase(s3, day)
			const timeBudgetMs =
				input.timeBudgetMs ??
				(fullBaseNight
					? d1PacedBackupFullBaseRunTimeBudgetMs
					: d1PacedBackupRunTimeBudgetMs)
			const tickByteBudget =
				input.tickByteBudget ??
				(fullBaseNight
					? d1PacedBackupFullBaseTickByteBudget
					: d1PacedBackupTickByteBudget)
			const startedAtMs = yield* Clock.currentTimeMillis

			// Cheap exit when every bound source already finished and sealed tonight.
			// Seal may span ticks under the time budget (large APP/AUDIT nights).
			let allDone = true
			let bindingsMissing = 0
			let nightsSealed = 0
			for (const source of sources) {
				if (!resolvePacedD1Binding(input.env, source.binding)) {
					bindingsMissing += 1
					continue
				}
				if (!(yield* sourceHasManifest(s3, day, source.name))) {
					allDone = false
					continue
				}
				if (yield* sourceHasSealedManifest(s3, source, day)) {
					continue
				}
				allDone = false
				if (
					yield* ensureSourceSealed({
						s3,
						source,
						day,
						startedAtMs,
						timeBudgetMs,
					})
				) {
					nightsSealed += 1
				}
			}
			if (allDone) {
				return {
					day,
					mode,
					skipped: nightsSealed === 0,
					reason: nightsSealed === 0 ? 'already-complete' : undefined,
					timeBudgetExhausted: false,
					sourcesWorked: 0,
					tablesCompleted: 0,
					manifestsWritten: 0,
					nightsSealed,
					bindingsMissing,
				}
			}

			const lane = yield* loadLaneProgress(s3, day)
			let sourcesWorked = 0
			let tablesCompleted = 0
			let manifestsWritten = 0
			let timeBudgetExhausted = false

			for (let offset = 0; offset < sources.length; offset += 1) {
				const index = (lane.nextSourceIndex + offset) % sources.length
				const source = sources[index]!
				const db = resolvePacedD1Binding(input.env, source.binding)
				if (!db) {
					continue
				}
				const alreadyManifest = yield* sourceHasManifest(s3, day, source.name)
				const alreadySealed = alreadyManifest
					? yield* sourceHasSealedManifest(s3, source, day)
					: false
				if (alreadyManifest && alreadySealed) continue

				const result = yield* workSourceTick({
					env: input.env,
					s3,
					source,
					db,
					day,
					now,
					startedAtMs,
					timeBudgetMs,
					walkerOpts: input.walkerOpts,
					partMaxBytes: input.partMaxBytes,
					tickByteBudget,
				})
				sourcesWorked += 1
				tablesCompleted += result.tablesCompleted
				if (result.manifestWritten) manifestsWritten += 1
				if (result.nightSealed) nightsSealed += 1
				lane.nextSourceIndex = (index + 1) % sources.length
				yield* persistLaneProgress(s3, lane)
				if (result.timeBudgetExhausted) {
					timeBudgetExhausted = true
					break
				}
				if ((yield* Clock.currentTimeMillis) - startedAtMs >= timeBudgetMs) {
					timeBudgetExhausted = true
					break
				}
			}

			const tickResult: D1PacedBackupTickResult = {
				day,
				mode,
				skipped: false,
				timeBudgetExhausted,
				sourcesWorked,
				tablesCompleted,
				manifestsWritten,
				nightsSealed,
				bindingsMissing,
			}
			console.info(
				'dr_d1_paced_backup_tick',
				JSON.stringify({
					...tickResult,
					elapsedMs: (yield* Clock.currentTimeMillis) - startedAtMs,
				}),
			)
			return tickResult
		}),
	)
	yield* lease.release()
	return yield* tickExit
})

/**
 * After the nightly window: require staging + sealed manifests for today.
 * Also require yesterday's sealed night so a missed seal cannot rot quietly.
 */
export const runD1PacedBackupWatchdogTick = Effect.fn(
	'd1-paced-backup.runD1PacedBackupWatchdogTick',
)(function* (input: {
	env: Env
	now: Date
	s3?: DrBackupS3Client
}): Effect.fn.Return<D1PacedBackupWatchdogResult, unknown> {
	const day = formatUtcDay(input.now)
	const expectedSealedDay = day
	const yesterday = utcDayMinus(day, 1)
	if (!isD1PacedBackupConfigured(input.env)) {
		return {
			day,
			skipped: true,
			reason: 'not-configured',
			incompleteSources: 0,
			missingSealedSources: 0,
			configuredSources: 0,
			expectedSealedDay,
		}
	}
	const config = readDrBackupS3Config(input.env)
	if (!config) {
		return {
			day,
			skipped: true,
			reason: 'not-configured',
			incompleteSources: 0,
			missingSealedSources: 0,
			configuredSources: 0,
			expectedSealedDay,
		}
	}
	const sources = parseD1PacedSources(input.env.DR_D1_PACED_SOURCES)
	const s3 = input.s3 ?? createDrBackupS3Client(config)
	let incomplete = 0
	let missingSealed = 0
	let configured = 0
	const missing: Array<string> = []
	for (const source of sources) {
		if (!resolvePacedD1Binding(input.env, source.binding)) continue
		configured += 1
		const hasStaging = yield* sourceHasManifest(s3, day, source.name)
		const hasSealedToday = yield* sourceHasSealedManifest(s3, source, day)
		const hasSealedYesterday = yield* sourceHasSealedManifest(
			s3,
			source,
			yesterday,
		)
		if (!hasStaging) {
			incomplete += 1
			missing.push(`${source.name}:staging:${day}`)
		}
		if (!hasSealedToday) {
			missingSealed += 1
			missing.push(`${source.name}:sealed:${day}`)
		}
		// Yesterday seal is required only when yesterday staging existed (seal
		// lag). The first successful paced night must not page for a missing
		// yesterday that never ran.
		if (!hasSealedYesterday) {
			const yesterdayStaging = yield* sourceHasManifest(
				s3,
				yesterday,
				source.name,
			)
			if (yesterdayStaging) {
				missingSealed += 1
				missing.push(`${source.name}:sealed:${yesterday}`)
			}
		}
	}
	const ok = incomplete === 0 && missingSealed === 0
	const result: D1PacedBackupWatchdogResult = {
		day,
		skipped: ok,
		reason: ok ? 'complete' : undefined,
		incompleteSources: incomplete,
		missingSealedSources: missingSealed,
		configuredSources: configured,
		expectedSealedDay,
	}
	console.info('dr_d1_paced_backup_watchdog', JSON.stringify(result))
	if (!ok) {
		throw new Error(
			`paced D1 shadow backup incomplete for ${day}: staging missing ${incomplete}, sealed missing ${missingSealed} (${missing.join(', ')}) of ${configured} sources`,
		)
	}
	return result
})

/** Hourly check for yesterday's staged sources that are still waiting to seal. */
export const runD1PacedFreshnessTick = Effect.fn(
	'd1-paced-backup.runD1PacedFreshnessTick',
)(function* (input: {
	env: Env
	now: Date
	s3?: DrBackupS3Client
}): Effect.fn.Return<D1PacedBackupWatchdogResult, unknown> {
	const today = formatUtcDay(input.now)
	// Hourly freshness always floors on yesterday so enabling the lane mid-day
	// (after 06:15) does not page until a paced night has had a chance to run.
	// The 06:15 watchdog is what asserts today's seal after the nightly window.
	const expectedSealedDay = utcDayMinus(today, 1)
	if (!isD1PacedBackupConfigured(input.env)) {
		return {
			day: today,
			skipped: true,
			reason: 'not-configured',
			incompleteSources: 0,
			missingSealedSources: 0,
			configuredSources: 0,
			expectedSealedDay,
		}
	}
	const config = readDrBackupS3Config(input.env)
	if (!config) {
		return {
			day: today,
			skipped: true,
			reason: 'not-configured',
			incompleteSources: 0,
			missingSealedSources: 0,
			configuredSources: 0,
			expectedSealedDay,
		}
	}
	const sources = parseD1PacedSources(input.env.DR_D1_PACED_SOURCES)
	const s3 = input.s3 ?? createDrBackupS3Client(config)
	let missingSealed = 0
	let configured = 0
	const missing: Array<string> = []
	for (const source of sources) {
		if (!resolvePacedD1Binding(input.env, source.binding)) continue
		configured += 1
		if (yield* sourceHasSealedManifest(s3, source, expectedSealedDay)) {
			continue
		}
		// No staging for that day means the lane never ran it (e.g. just
		// enabled) — do not page. Staging without seal is seal lag.
		if (!(yield* sourceHasManifest(s3, expectedSealedDay, source.name))) {
			continue
		}
		missingSealed += 1
		missing.push(source.name)
	}
	const result: D1PacedBackupWatchdogResult = {
		day: today,
		skipped: missingSealed === 0,
		reason: missingSealed === 0 ? 'fresh' : undefined,
		incompleteSources: 0,
		missingSealedSources: missingSealed,
		configuredSources: configured,
		expectedSealedDay,
	}
	console.info('dr_d1_paced_freshness', JSON.stringify(result))
	if (missingSealed > 0) {
		throw new Error(
			`paced D1 sealed night missing for ${expectedSealedDay}: ${missing.join(', ')} (${missingSealed}/${configured})`,
		)
	}
	return result
})
