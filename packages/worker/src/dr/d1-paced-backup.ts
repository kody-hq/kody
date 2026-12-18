import { choosePacedD1NightMode } from './d1-paced-night-mode.ts'
import {
	putStagingPart,
	readStagingPart,
	readStagingTip,
	stagingTipVersion,
} from './d1-paced-staging-parts.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { parsePacedD1PartsPointer } from '@kody-internal/shared/backup-d1-paced-read.ts'
import {
	pacedD1BackupSchemaVersion,
	pacedD1PrimaryKeySchemaVersion,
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
	type PacedD1EncodedCell,
} from '@kody-internal/shared/backup-d1-paced-encode.ts'
import {
	buildPacedD1NightManifest,
	createMemoryPacedD1IndexReader,
	discoverPacedD1Schema,
	pacedD1WalkColumns,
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
	DrBackupPreconditionFailedError,
	readDrBackupS3Config,
	type DrBackupS3Client,
} from '#worker/dr/backup-s3.ts'
import {
	d1PacedBackupCatchUpLookbackDays,
	d1PacedTodaySealGraceUtcHour,
	shouldRunD1PacedBackupCatchUpCron,
	shouldRunD1PacedBackupCron,
} from '#worker/dr/d1-paced-backup-schedule.ts'
import {
	D1PacedBackupLeaseLostError,
	claimD1PacedBackupLease,
	guardDrBackupS3Writes,
} from '#worker/dr/d1-paced-backup-lease.ts'
import {
	parseD1PacedSources,
	resolvePacedD1Binding,
	type PacedD1SourceConfig,
} from '#worker/dr/d1-paced-backup-sources.ts'
import {
	publishPacedD1NightManifest,
	sealPacedD1SourceNight,
	sealPacedD1WalkTable,
	type PacedD1TableSealMetrics,
	type PacedD1SealTickProgress,
} from '#worker/dr/d1-paced-backup-seal.ts'

export {
	shouldRunD1PacedBackupCatchUpCron,
	shouldRunD1PacedBackupCron,
	shouldRunD1PacedBackupWatchdogCron,
	shouldRunD1PacedRestoreDrillCron,
	shouldRunD1PacedFreshnessCron,
} from '#worker/dr/d1-paced-backup-schedule.ts'
export {
	parseD1PacedSources,
	resolvePacedD1Binding,
} from '#worker/dr/d1-paced-backup-sources.ts'

/** Default wall budget for a paced D1 tick. Full-base nights use a larger budget. */
export const d1PacedBackupRunTimeBudgetMs = 45_000
const d1PacedBackupNightlyDeltaTimeBudgetMs = 90_000
const d1PacedBackupSealTimeBudgetMs = 120_000

/**
 * Flush a staging part when in-tick TSV buffers reach this many UTF-8 bytes
 * at a page or delete boundary (data + index).
 */
export const d1PacedBackupPartMaxBytes = 4 * 1024 * 1024

/**
 * Soft per-table emitted-byte budget. Once flushed bytes for this table walk
 * hit this cap, the walker stops at a resumable cursor so the next tick resumes even
 * if wall time remains. This is not a heap bound; parts flush at
 * `d1PacedBackupPartMaxBytes` on page or delete boundaries.
 */
export const d1PacedBackupTickByteBudget = 32 * 1024 * 1024

/**
 * Sunday UTC and operator-requested full-base nights use a larger wall
 * budget and per-table byte budget because the walk copies every row.
 * See docs/contributing/disaster-recovery/architecture.md for the measured budget.
 */
const d1PacedBackupFullBaseRunTimeBudgetMs = 4 * d1PacedBackupRunTimeBudgetMs
const d1PacedBackupFullBaseTickByteBudget = 4 * d1PacedBackupTickByteBudget

const utf8Encoder = new TextEncoder()

function utf8ByteLength(text: string) {
	return utf8Encoder.encode(text).byteLength
}
type NightMeta = {
	schemaVersion: typeof pacedD1BackupSchemaVersion
	/** Ties a replacement to its own walk, even across a rollback. */
	repairId?: string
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
	bonusSource?: string
}

type WalkProgress = PacedD1ProgressCursor & {
	repairId?: string
	partDigests?: Array<{ data: string; index: string }>
	/** Only needed when a different, uncommitted manifest took the base key. */
	tableManifestVersions?: Record<string, string>
	sealedTables?: Array<string>
	readyManifestSha256?: string
	readyManifestText?: string
	walkComplete?: true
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

type D1PacedBackupTickMode = 'nightly' | 'catch-up' | 'operator'

type PacedD1WalkTickProgress = {
	binding: PacedD1SourceConfig['binding']
	rowsRead: number
	bytesStaged: number
	currentTable: string | null
	yieldReason:
		| 'walk-wall-budget'
		| 'seal-wall-budget'
		| 'byte-budget'
		| 'd1-backoff'
		| 'stop-requested'
		| null
}

type PacedD1TableTickSummary = PacedD1TableSealMetrics & {
	rowsRead: number
	pages: number
	initialPageSize: number | null
	finalPageSize: number | null
	nextPageSize: number | null
	bytesStaged: number
	partsStaged: number
	queryMs: number
	walkMs: number
	stagingMs: number
	finalizeMs: number
}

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
	sealProgress: Array<PacedD1SealTickProgress>
	walkProgress: Array<PacedD1WalkTickProgress>
}

export type D1PacedBackupWatchdogResult = {
	day: string
	skipped: boolean
	reason?: string
	incompleteSources: number
	missingSealedSources: number
	/** Staged tonight but still sealing; catch-up and freshness own these. */
	sealPendingSources?: number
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
	versions?: WalkProgress['tableManifestVersions'],
) {
	const key = `${pacedD1StagingPrefix(day, databaseName)}table-manifests/${encodeURIComponent(table)}.json`
	const version = versions?.[table]
	return typeof version === 'string' ? `${key}.${version}` : key
}

function pacedD1LaneProgressKey(day: string) {
	return `staging/${day}/d1-paced/lane-progress.json`
}

/**
 * Tick-local writer: only the current part's lines live in memory. Callers
 * flush to staging part objects whenever `bufferedBytes` crosses
 * `d1PacedBackupPartMaxBytes` at a page or delete boundary, then `clear()`.
 *
 * `finalize()` hashes only the residual buffer (normally empty after a flush).
 * Full table digests come from `finalizeTableParts` over checkpointed digests.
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
		async finalize() {
			// Hash only the residual part buffer — never re-encode a multi-MB
			// accumulation. Callers must flush oversized buffers before this.
			return {
				dataSha256: await sha256HexOfText(state.data),
				indexSha256: await sha256HexOfText(state.index),
			}
		},
	}
}
async function readTimeTravelBookmark(db: D1Database): Promise<string | null> {
	try {
		if (typeof db.withSession !== 'function') return null
		const session = db.withSession()
		// Workers return null from getBookmark() until the session has run a
		// query; a cheap SELECT materializes the bookmark for the night meta.
		await session.prepare('SELECT 1 AS ok').first()
		const bookmark = session.getBookmark()
		return typeof bookmark === 'string' && bookmark.trim().length > 0
			? bookmark
			: null
	} catch (error) {
		reportHandledError('read-d1-time-travel-bookmark', error)
		return null
	}
}

async function flushTablePart(input: {
	s3: DrBackupS3Client
	day: string
	databaseName: string
	table: string
	partIndex: number
	data: string
	index: string
	digest: { data: string; index: string }
}) {
	await Promise.all([
		putStagingPart(
			input.s3,
			pacedD1StagingDataPartKey(
				input.day,
				input.databaseName,
				input.table,
				input.partIndex,
			),
			input.data,
			input.digest.data,
		),
		putStagingPart(
			input.s3,
			pacedD1StagingIndexPartKey(
				input.day,
				input.databaseName,
				input.table,
				input.partIndex,
			),
			input.index,
			input.digest.index,
		),
	])
}

/**
 * Backfill digests for checkpoints written before part digests were saved.
 */
async function readLegacyPartDigest(input: {
	s3: DrBackupS3Client
	day: string
	databaseName: string
	table: string
	partIndex: number
}): Promise<NonNullable<WalkProgress['partDigests']>[number]> {
	const readDigest = async (key: string) => {
		const bytes = await input.s3.getBytes(key)
		if (!bytes) throw new Error(`paced D1 missing staging part ${key}`)
		return sha256HexOfBytes(bytes)
	}
	return {
		data: await readDigest(
			pacedD1StagingDataPartKey(
				input.day,
				input.databaseName,
				input.table,
				input.partIndex,
			),
		),
		index: await readDigest(
			pacedD1StagingIndexPartKey(
				input.day,
				input.databaseName,
				input.table,
				input.partIndex,
			),
		),
	}
}

async function finalizeTableParts(input: {
	s3: DrBackupS3Client
	day: string
	databaseName: string
	table: string
	partDigests: NonNullable<WalkProgress['partDigests']>
}): Promise<{ dataSha256: string; indexSha256: string }> {
	const empty = input.partDigests.length === 0
	const dataPartDigests = input.partDigests.map(({ data }) => data)
	const indexPartDigests = input.partDigests.map(({ index }) => index)

	const dataSha256 = await sha256HexOfText(
		empty ? '' : `${dataPartDigests.join('\n')}\n`,
	)
	const indexSha256 = empty
		? dataSha256
		: await sha256HexOfText(`${indexPartDigests.join('\n')}\n`)
	const pointer = empty
		? ''
		: `${JSON.stringify({
				schemaVersion: pacedD1BackupSchemaVersion,
				kind: 'paced-d1-parts',
				partCount: input.partDigests.length,
				dataSha256,
				indexSha256,
				dataPartDigests,
				indexPartDigests,
			})}\n`
	const digest = empty ? dataSha256 : await sha256HexOfText(pointer)
	const options = {
		version: stagingTipVersion({ dataSha256, indexSha256 }),
		contentType: empty ? 'text/tab-separated-values' : 'application/json',
	}
	await Promise.all([
		putStagingPart(
			input.s3,
			pacedD1StagingDataKey(input.day, input.databaseName, input.table),
			pointer,
			digest,
			options,
		),
		putStagingPart(
			input.s3,
			pacedD1StagingIndexKey(input.day, input.databaseName, input.table),
			pointer,
			digest,
			options,
		),
	])
	return { dataSha256, indexSha256 }
}

async function loadPreviousNight(input: {
	s3: DrBackupS3Client
	source: PacedD1SourceConfig
	day: string
}): Promise<PrevNight | null> {
	const prevDay = utcDayMinus(input.day, 1)
	const tier = pacedD1RetentionTierForDay(prevDay)
	const sealedKey = pacedD1SealedManifestKey(tier, input.source.id, prevDay)
	const sealed = await input.s3.getText(sealedKey)
	if (sealed) {
		try {
			const manifest = parsePacedD1NightManifest(JSON.parse(sealed.text))
			return {
				day: prevDay,
				manifest,
				manifestSha256: await sha256HexOfText(sealed.text),
				indexLocation: 'sealed',
			}
		} catch (error) {
			reportHandledError('read-paced-d1-sealed-manifest', error)
			// Fall through to staging.
		}
	}
	const staging = await input.s3.getText(
		pacedD1StagingManifestKey(prevDay, input.source.name),
	)
	if (!staging) return null
	try {
		const manifest = parsePacedD1NightManifest(JSON.parse(staging.text))
		return {
			day: prevDay,
			manifest,
			manifestSha256: await sha256HexOfText(staging.text),
			indexLocation: 'staging',
		}
	} catch (error) {
		reportHandledError('read-paced-d1-staging-manifest', error)
		return null
	}
}

/**
 * Reads the previous night's multipart index one part at a time, starting
 * at the saved part on resume.
 */
function createPartsIndexReader(input: {
	s3: DrBackupS3Client
	partCount: number
	startPart: number
	partKey: (partIndex: number) => string
	stagingDigests?: Array<string>
	label: string
}): PrevIndexReader {
	let partIndex = Math.min(input.startPart, input.partCount)
	let partLoaded = false
	let lines: Array<string> = []
	let lineIndex = 0
	let cur: PacedD1IndexEntry | null = null
	let done = partIndex >= input.partCount

	const refill = async () => {
		while (lineIndex >= lines.length && partIndex < input.partCount) {
			const key = input.partKey(partIndex)
			const bytes = input.stagingDigests
				? await readStagingPart(input.s3, key, input.stagingDigests[partIndex]!)
				: await input.s3.getBytes(key)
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
	}

	return {
		async peek() {
			if (cur || done) return cur
			await refill()
			if (done || lineIndex >= lines.length) {
				done = true
				return null
			}
			cur = parsePacedD1IndexLine(lines[lineIndex++]!)
			return cur
		},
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

async function openPrevIndex(input: {
	s3: DrBackupS3Client
	source: PacedD1SourceConfig
	prev: PrevNight
	table: string
	startPart: number
}): Promise<PrevIndexReader> {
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
	const expected = input.prev.manifest.tables[input.table]!
	const tip =
		input.prev.indexLocation === 'staging'
			? await readStagingTip(input.s3, key, 'index', expected)
			: await input.s3.getText(key)
	if (!tip) throw new Error(`paced D1 missing previous index: ${key}`)
	const body = tip.text
	const pointer =
		'pointer' in tip ? tip.pointer : parsePacedD1PartsPointer(body)
	if (pointer) {
		if (
			pointer.indexSha256 !== expected.indexSha256 ||
			(await sha256HexOfText(`${pointer.indexPartDigests.join('\n')}\n`)) !==
				expected.indexSha256
		)
			throw new Error(`paced D1 previous index digest mismatch: ${key}`)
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
			stagingDigests: pointer.indexPartDigests,
			partKey: (partIndex) =>
				pacedD1StagingIndexPartKey(
					input.prev.day,
					input.source.name,
					input.table,
					partIndex,
				),
		})
	}
	if (
		input.prev.indexLocation === 'sealed' &&
		(await sha256HexOfText(body)) !== expected.indexSha256
	)
		throw new Error(`paced D1 previous index digest mismatch: ${key}`)
	return { ...createMemoryPacedD1IndexReader(body), resumePart: () => 0 }
}

async function loadOrCreateNightMeta(input: {
	s3: DrBackupS3Client
	source: PacedD1SourceConfig
	db: D1Database
	day: string
	now: Date
	forceFullBase: boolean
	existing: { meta: NightMeta; etag: string | null } | null
	hasCheckpoint: boolean
	prev: PrevNight | null
	schema: PacedD1SchemaSnapshot
}): Promise<NightMeta> {
	const key = pacedD1StagingNightMetaKey(input.day, input.source.name)
	const { existing } = input
	if (existing) {
		const parsed = existing.meta
		if (
			parsed.schemaVersion === pacedD1BackupSchemaVersion &&
			parsed.day === input.day &&
			parsed.databaseName === input.source.name
		) {
			if (parsed.schemaHash !== input.schema.schemaHash) {
				parsed.schemaStableDuringWalk = false
			}
			parsed.forceFullBase = parsed.forceFullBase === true
			if (parsed.forceFullBase === input.forceFullBase) return parsed
			if (parsed.forceFullBase) {
				throw new Error(`Conflicting paced backup mode for ${key}`)
			}
		}
		// A late normal write can race a full-base decision. Never
		// replace metadata if we already observed a checkpoint.
		if (input.hasCheckpoint || !existing.etag) {
			throw new Error(`Cannot replace paced backup metadata for ${key}`)
		}
	}
	const meta: NightMeta = {
		schemaVersion: pacedD1BackupSchemaVersion,
		repairId: existing ? crypto.randomUUID() : undefined,
		day: input.day,
		databaseName: input.source.name,
		databaseId: input.source.id,
		startedAt: input.now.toISOString(),
		prevDay: input.prev?.day ?? null,
		prevManifestSha256: input.prev?.manifestSha256 ?? null,
		schemaHash: input.schema.schemaHash,
		schemaStableDuringWalk: true,
		timeTravelBookmark: await readTimeTravelBookmark(input.db),
		extras: input.schema.extras,
		sqliteSequence: input.schema.sqliteSequence,
		queries: 0,
		rowsRead: 0,
		d1RowsRead: 0,
		bytesOut: 0,
		queryMs: [],
		wallStartedAtMs: Date.now(),
		forceFullBase: input.forceFullBase,
	}
	await input.s3.put(key, `${JSON.stringify(meta)}\n`, {
		contentType: 'application/json',
		...(existing?.etag ? { ifMatch: existing.etag } : { ifNoneMatch: '*' }),
	})
	return meta
}

async function persistNightMeta(s3: DrBackupS3Client, meta: NightMeta) {
	await s3.put(
		pacedD1StagingNightMetaKey(meta.day, meta.databaseName),
		`${JSON.stringify(meta)}\n`,
		{ contentType: 'application/json' },
	)
}

function parseWalkProgress(raw: { text: string } | null): WalkProgress | null {
	if (!raw) return null
	try {
		const progress: WalkProgress = parsePacedD1ProgressCursor(
			JSON.parse(raw.text),
		)
		if (
			progress.partDigests !== undefined &&
			(progress.currentTable === null ||
				!Array.isArray(progress.partDigests) ||
				progress.partDigests.length > progress.partCount ||
				!progress.partDigests.every(
					(part) =>
						part &&
						typeof part.data === 'string' &&
						typeof part.index === 'string' &&
						/^[0-9a-f]{64}$/.test(part.data) &&
						/^[0-9a-f]{64}$/.test(part.index),
				))
		)
			throw new Error('invalid paced D1 staging part digests')
		if (
			progress.tableManifestVersions !== undefined &&
			(!progress.tableManifestVersions ||
				typeof progress.tableManifestVersions !== 'object' ||
				Array.isArray(progress.tableManifestVersions) ||
				!Object.entries(progress.tableManifestVersions).every(
					([table, hash]) =>
						progress.completedTables.includes(table) &&
						typeof hash === 'string' &&
						/^[0-9a-f]{64}$/.test(hash),
				))
		)
			throw new Error('invalid paced D1 table manifest versions')
		if (
			progress.walkComplete !== undefined &&
			(progress.walkComplete !== true || progress.currentTable !== null)
		)
			throw new Error('invalid paced D1 completed walk checkpoint')
		if (
			progress.sealedTables !== undefined &&
			(!Array.isArray(progress.sealedTables) ||
				!progress.sealedTables.every((name) =>
					progress.completedTables.includes(name),
				))
		)
			throw new Error('invalid paced D1 walk seal checkpoint')
		if (
			progress.readyManifestSha256 !== undefined &&
			(typeof progress.readyManifestSha256 !== 'string' ||
				!/^[0-9a-f]{64}$/.test(progress.readyManifestSha256) ||
				progress.currentTable !== null ||
				!progress.completedTables.every((table) =>
					progress.sealedTables?.includes(table),
				))
		)
			throw new Error('invalid paced D1 final manifest checkpoint')
		if (
			progress.readyManifestText !== undefined &&
			(typeof progress.readyManifestText !== 'string' ||
				!progress.readyManifestSha256)
		)
			throw new Error('invalid paced D1 final manifest body')
		return progress
	} catch {
		return null
	}
}

async function persistProgress(s3: DrBackupS3Client, progress: WalkProgress) {
	await s3.put(
		pacedD1StagingProgressKey(progress.day, progress.databaseName),
		`${JSON.stringify(progress)}\n`,
		{ contentType: 'application/json' },
	)
}

async function clearProgress(
	s3: DrBackupS3Client,
	day: string,
	databaseName: string,
) {
	// Staging is mutable; overwrite progress with a tombstone-free delete via
	// empty object is not available on the S3 helper — leave key absent by
	// writing a terminal marker only when replaced by manifest. Callers stop
	// reading progress once the staging manifest exists.
	await s3.put(
		pacedD1StagingProgressKey(day, databaseName),
		`${JSON.stringify({ cleared: true, day, databaseName })}\n`,
		{ contentType: 'application/json' },
	)
}

async function loadLaneProgress(
	s3: DrBackupS3Client,
	day: string,
): Promise<LaneProgress> {
	const raw = await s3.getText(pacedD1LaneProgressKey(day))
	if (raw) {
		try {
			const parsed = JSON.parse(raw.text) as LaneProgress
			if (
				parsed.schemaVersion === pacedD1BackupSchemaVersion &&
				parsed.day === day &&
				Number.isSafeInteger(parsed.nextSourceIndex) &&
				parsed.nextSourceIndex >= 0 &&
				(parsed.bonusSource === undefined ||
					typeof parsed.bonusSource === 'string')
			) {
				return parsed
			}
		} catch {
			// Recreate.
		}
	}
	return {
		schemaVersion: pacedD1BackupSchemaVersion,
		day,
		nextSourceIndex: 0,
	}
}

async function persistLaneProgress(s3: DrBackupS3Client, lane: LaneProgress) {
	await s3.put(pacedD1LaneProgressKey(lane.day), `${JSON.stringify(lane)}\n`, {
		contentType: 'application/json',
	})
}

async function sourceHasManifest(
	s3: DrBackupS3Client,
	day: string,
	databaseName: string,
) {
	const head = await s3.head(pacedD1StagingManifestKey(day, databaseName))
	return head.exists
}

async function sourceWalkComplete(
	s3: DrBackupS3Client,
	day: string,
	databaseName: string,
) {
	return (
		(await sourceHasManifest(s3, day, databaseName)) ||
		parseWalkProgress(
			await s3.getText(pacedD1StagingProgressKey(day, databaseName)),
		)?.walkComplete === true
	)
}

/** Crashed mid-flight: progress or night-meta without a finished manifest. */
async function sourceHasInProgressWork(
	s3: DrBackupS3Client,
	day: string,
	databaseName: string,
) {
	if (await sourceHasManifest(s3, day, databaseName)) return false
	const progress = await s3.head(pacedD1StagingProgressKey(day, databaseName))
	const meta = await s3.head(pacedD1StagingNightMetaKey(day, databaseName))
	return progress.exists || meta.exists
}

async function sourceNeedsManifest(
	s3: DrBackupS3Client,
	day: string,
	databaseName: string,
) {
	return !(await sourceHasManifest(s3, day, databaseName))
}

async function sourceNeedsSeal(
	s3: DrBackupS3Client,
	source: PacedD1SourceConfig,
	day: string,
) {
	if (!(await sourceHasManifest(s3, day, source.name))) return false
	return !(await sourceHasSealedManifest(s3, source, day))
}

/**
 * Oldest unfinished night first: crashed mid-walk, staging without seal, then
 * today when any bound source still lacks a staging manifest. Catch-up must
 * reseal failed seals — staging alone is not "done".
 */
async function findStrandedPacedDay(input: {
	s3: DrBackupS3Client
	today: string
	lookbackDays: number
	sources: Array<PacedD1SourceConfig>
	env: Env
}): Promise<string | null> {
	for (let offset = input.lookbackDays; offset >= 1; offset -= 1) {
		const candidate = utcDayMinus(input.today, offset)
		for (const source of input.sources) {
			if (!resolvePacedD1Binding(input.env, source.binding)) continue
			if (await sourceHasInProgressWork(input.s3, candidate, source.name)) {
				return candidate
			}
			if (await sourceNeedsSeal(input.s3, source, candidate)) {
				return candidate
			}
		}
	}
	for (const source of input.sources) {
		if (!resolvePacedD1Binding(input.env, source.binding)) continue
		if (await sourceNeedsManifest(input.s3, input.today, source.name)) {
			return input.today
		}
		if (await sourceNeedsSeal(input.s3, source, input.today)) {
			return input.today
		}
	}
	return null
}

function createInitialProgress(input: {
	day: string
	source: PacedD1SourceConfig
	schema: PacedD1SchemaSnapshot
	now: Date
	prev: PrevNight | null
	repairId?: string
}): WalkProgress {
	return {
		schemaVersion: pacedD1BackupSchemaVersion,
		repairId: input.repairId,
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

async function finalizeSourceNight(input: {
	s3: DrBackupS3Client
	source: PacedD1SourceConfig
	day: string
	schema: PacedD1SchemaSnapshot
	meta: NightMeta
	progress: WalkProgress
}) {
	const tables: Record<string, PacedD1TableManifest> = {}
	for (const tableName of input.progress.completedTables) {
		const raw = await input.s3.getText(
			pacedD1StagingTableManifestKey(
				input.day,
				input.source.name,
				tableName,
				input.progress.tableManifestVersions,
			),
		)
		if (!raw) {
			throw new Error(
				`paced D1 missing table manifest for ${input.source.name}.${tableName}`,
			)
		}
		tables[tableName] = JSON.parse(raw.text) as PacedD1TableManifest
	}
	const wallMs = Math.max(1, Date.now() - input.meta.wallStartedAtMs)
	const { manifest, sha256 } = await buildPacedD1NightManifest({
		databaseName: input.source.name,
		databaseId: input.source.id,
		day: input.day,
		startedAt: input.meta.startedAt,
		finishedAt: new Date().toISOString(),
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
	})
	const text = `${JSON.stringify(manifest, null, 1)}\n`
	const progressKey = pacedD1StagingProgressKey(input.day, input.source.name)
	const { etag } = await input.s3.head(progressKey)
	await input.s3.put(
		progressKey,
		`${JSON.stringify({ ...input.progress, walkComplete: true, readyManifestSha256: sha256, readyManifestText: text })}\n`,
		{
			contentType: 'application/json',
			...(etag ? { ifMatch: etag } : { ifNoneMatch: '*' }),
		},
	)
	await stageCompletedWalkManifest(input.s3, input.day, input.source.name, text)
	await publishPacedD1NightManifest({
		s3: input.s3,
		source: input.source,
		day: input.day,
		text,
	})
	await clearProgress(input.s3, input.day, input.source.name)
}

async function stageCompletedWalkManifest(
	s3: DrBackupS3Client,
	day: string,
	databaseName: string,
	text: string,
) {
	const key = pacedD1StagingManifestKey(day, databaseName)
	try {
		await s3.put(key, text, {
			contentType: 'application/json',
			ifNoneMatch: '*',
		})
	} catch (error) {
		if (
			!(error instanceof DrBackupPreconditionFailedError) ||
			(await s3.getText(key))?.text !== text
		)
			throw error
	}
}

async function sourceHasSealedManifest(
	s3: DrBackupS3Client,
	source: PacedD1SourceConfig,
	day: string,
) {
	const tier = pacedD1RetentionTierForDay(day)
	const head = await s3.head(pacedD1SealedManifestKey(tier, source.id, day))
	return head.exists
}

async function workSourceTick(input: {
	env: Env
	s3: DrBackupS3Client
	source: PacedD1SourceConfig
	db: D1Database
	day: string
	now: Date
	startedAtMs: number
	timeBudgetMs: number
	priorSealElapsedMs: number
	forceFullBase: boolean
	hasStagingManifest: boolean
	sealTimeBudgetMs: number
	walkerOpts?: Partial<PacedD1WalkerOptions>
	partMaxBytes?: number
	tickByteBudget: number
	tableSummary: (table: string) => PacedD1TableTickSummary
}): Promise<{
	timeBudgetExhausted: boolean
	tablesCompleted: number
	manifestWritten: boolean
	nightSealed: boolean
	sealProgress?: PacedD1SealTickProgress
	walkProgress: PacedD1WalkTickProgress
	sealBacklog?: boolean
}> {
	let tablesCompleted = 0
	let manifestWritten = false
	let nightSealed = false
	const walkProgress: PacedD1WalkTickProgress = {
		binding: input.source.binding,
		rowsRead: 0,
		bytesStaged: 0,
		currentTable: null,
		yieldReason: null,
	}
	const progressKey = pacedD1StagingProgressKey(input.day, input.source.name)
	const observed = await input.s3.getText(progressKey)
	const savedProgress = parseWalkProgress(observed)
	const storedMeta =
		input.hasStagingManifest && !savedProgress
			? null
			: await input.s3.getText(
					pacedD1StagingNightMetaKey(input.day, input.source.name),
				)
	const existing = storedMeta && {
		meta: JSON.parse(storedMeta.text) as NightMeta,
		etag: storedMeta.etag,
	}
	// Permanent: a rollback worker can send its first checkpoint without
	// reserving a cursor. It can arrive even after a repair's reservation.
	// Check before resuming the walk or publishing a ready manifest.
	if (savedProgress && !existing) {
		throw new Error(`Missing paced backup metadata for ${progressKey}`)
	}
	if (observed && savedProgress?.repairId !== existing?.meta.repairId) {
		throw new Error(
			`Paced backup checkpoint does not match repaired metadata for ${progressKey}`,
		)
	}
	if (
		input.hasStagingManifest ||
		savedProgress?.readyManifestText !== undefined
	) {
		const progress = savedProgress
		if (progress?.readyManifestSha256) {
			if ((existing?.meta.forceFullBase === true) !== input.forceFullBase) {
				throw new Error(`Conflicting paced backup mode for ${progressKey}`)
			}
			const staged = input.hasStagingManifest
				? await input.s3.getText(
						pacedD1StagingManifestKey(input.day, input.source.name),
					)
				: null
			const text = input.hasStagingManifest
				? staged?.text
				: progress.readyManifestText
			if (
				!text ||
				(await sha256HexOfText(text)) !== progress.readyManifestSha256
			) {
				throw new Error(
					'paced D1 staged manifest does not match completed walk',
				)
			}
			if (!input.hasStagingManifest) {
				await stageCompletedWalkManifest(
					input.s3,
					input.day,
					input.source.name,
					text,
				)
				manifestWritten = true
			}
			await publishPacedD1NightManifest({
				s3: input.s3,
				source: input.source,
				day: input.day,
				text,
			})
			await clearProgress(input.s3, input.day, input.source.name)
			return {
				timeBudgetExhausted: false,
				tablesCompleted,
				manifestWritten,
				nightSealed: true,
				walkProgress,
				sealProgress: {
					binding: input.source.binding,
					phase: 'complete',
					table: null,
					nextPart: null,
					partsValidated: 0,
					partsSealed: 0,
					tablesSealedThisTick: 0,
					tablesSealed: progress.completedTables.length,
					totalTables: progress.completedTables.length,
					elapsedMs: 0,
				},
			}
		}
		const { complete, ...sealProgress } = await sealPacedD1SourceNight({
			s3: input.s3,
			source: input.source,
			day: input.day,
			startedAtMs: input.startedAtMs,
			timeBudgetMs: input.sealTimeBudgetMs,
			tableMetrics: input.tableSummary,
		})
		walkProgress.currentTable = sealProgress.table
		if (!complete) walkProgress.yieldReason = 'seal-wall-budget'
		return {
			timeBudgetExhausted: !complete,
			tablesCompleted,
			manifestWritten,
			nightSealed: complete,
			sealProgress,
			walkProgress,
			sealBacklog: !complete,
		}
	}

	const schema = await discoverPacedD1Schema(input.db as PacedD1Database)
	const prev = await loadPreviousNight({
		s3: input.s3,
		source: input.source,
		day: input.day,
	})
	const meta = await loadOrCreateNightMeta({
		s3: input.s3,
		source: input.source,
		db: input.db,
		day: input.day,
		now: input.now,
		forceFullBase: input.forceFullBase,
		existing,
		hasCheckpoint: observed !== null,
		prev,
		schema,
	})
	let progress: WalkProgress =
		savedProgress ??
		createInitialProgress({
			day: input.day,
			source: input.source,
			schema,
			now: input.now,
			prev,
			repairId: meta.repairId,
		})

	// Advance the revision before doing work. A delayed checkpoint from
	// the previous holder can no longer commit after this handoff, even
	// when a new tick exits before its next checkpoint.
	progress.revision += 1
	const reservation = `${JSON.stringify(progress)}\n`
	try {
		await input.s3.put(progressKey, reservation, {
			contentType: 'application/json',
			...(observed?.etag ? { ifMatch: observed.etag } : { ifNoneMatch: '*' }),
		})
	} catch (error) {
		if (
			!(error instanceof DrBackupPreconditionFailedError) ||
			(await input.s3.getText(progressKey))?.text !== reservation
		)
			throw error
	}

	const remainingTables = schema.tables.filter(
		(table) => !progress.completedTables.includes(table.name),
	)
	const invalidateWalkComplete =
		remainingTables.length > 0 && progress.walkComplete
	delete progress.readyManifestSha256
	if (invalidateWalkComplete) delete progress.walkComplete
	const currentTable = remainingTables.find(
		(table) => table.name === progress.currentTable,
	)
	// Older rowid checkpoints only identify the whole schema. Keep their
	// position while it matches, otherwise rewalk just the unfinished table.
	const restartTable =
		!currentTable ||
		(progress.currentTableSchemaHash === undefined
			? currentTable.keyKind === 'primary' ||
				progress.schemaHash !== schema.schemaHash
			: currentTable.schemaHash !== progress.currentTableSchemaHash)
	if (progress.currentTable !== null && restartTable) {
		progress = {
			...progress,
			currentTable: null,
			currentTableSchemaHash: undefined,
			lastRowid: null,
			lastKey: undefined,
			partialUpserts: 0,
			partialDeletes: 0,
			partialCount: 0,
			partialChecksum: '0000000000000000',
			partCount: 0,
			partDigests: undefined,
			prevIndexPart: 0,
			revision: progress.revision + 1,
		}
		await persistProgress(input.s3, progress)
	} else if (invalidateWalkComplete) {
		await persistProgress(input.s3, progress)
	}
	const sealedTables = new Set(progress.sealedTables)
	let sealProgress: PacedD1SealTickProgress | undefined
	const sealTable = async (table: string, stagedTableManifest: string) => {
		if (sealedTables.has(table)) return true
		const { complete, ...result } = await sealPacedD1WalkTable({
			s3: input.s3,
			source: input.source,
			day: input.day,
			table,
			stagedTableManifest,
			startedAtMs: input.startedAtMs,
			timeBudgetMs: input.sealTimeBudgetMs,
			tableMetrics: input.tableSummary,
		})
		if (complete) sealedTables.add(table)
		sealProgress = {
			...result,
			phase: complete ? 'walk' : result.phase,
			tablesSealed: sealedTables.size,
			totalTables: progress.completedTables.length + remainingTables.length,
			tablesSealedThisTick:
				(sealProgress?.tablesSealedThisTick ?? 0) + result.tablesSealedThisTick,
			partsValidated:
				(sealProgress?.partsValidated ?? 0) + result.partsValidated,
			partsSealed: (sealProgress?.partsSealed ?? 0) + result.partsSealed,
			elapsedMs: (sealProgress?.elapsedMs ?? 0) + result.elapsedMs,
		}
		return complete
	}
	const readTableManifest = async (table: string) => {
		const raw = await input.s3.getText(
			pacedD1StagingTableManifestKey(
				input.day,
				input.source.name,
				table,
				progress.tableManifestVersions,
			),
		)
		if (!raw)
			throw new Error(`paced D1 missing staging table manifest: ${table}`)
		return raw.text
	}
	const yieldTick = (
		yieldReason: NonNullable<PacedD1WalkTickProgress['yieldReason']>,
		currentTable: string | null,
	) => ({
		timeBudgetExhausted: true,
		tablesCompleted,
		manifestWritten,
		nightSealed,
		sealProgress,
		walkProgress: { ...walkProgress, yieldReason, currentTable },
		sealBacklog: sealedTables.size < progress.completedTables.length,
	})
	for (const table of progress.completedTables) {
		if (sealedTables.has(table)) continue
		if (!(await sealTable(table, await readTableManifest(table))))
			return yieldTick('seal-wall-budget', table)
		progress = { ...progress, sealedTables: [...sealedTables] }
		await persistProgress(input.s3, progress)
		if (
			Date.now() - input.startedAtMs >= input.sealTimeBudgetMs &&
			(remainingTables.length > 0 ||
				sealedTables.size < progress.completedTables.length)
		)
			return yieldTick('seal-wall-budget', remainingTables[0]?.name ?? null)
	}

	const budgetElapsed = () => Date.now() - input.startedAtMs
	const completeTable = async (name: string, stagedTableManifest: string) => {
		// A table manifest PUT can arrive after a replacement tick already
		// checkpointed different parts. Only the progress write below commits
		// this selection. Never adopt an uncheckpointed marker on restart.
		const started = Date.now()
		const key = pacedD1StagingTableManifestKey(
			input.day,
			input.source.name,
			name,
		)
		const digest = await sha256HexOfText(stagedTableManifest)
		const selected = await putStagingPart(
			input.s3,
			key,
			stagedTableManifest,
			digest,
			{
				contentType: 'application/json',
			},
		)
		input.tableSummary(name).finalizeMs += Date.now() - started
		progress = {
			...progress,
			...(selected === key
				? {}
				: {
						tableManifestVersions: {
							...progress.tableManifestVersions,
							[name]: digest,
						},
					}),
			completedTables: [...progress.completedTables, name],
			currentTable: null,
			currentTableSchemaHash: undefined,
			lastRowid: null,
			lastKey: undefined,
			partialUpserts: 0,
			partialDeletes: 0,
			partialCount: 0,
			partialChecksum: '0000000000000000',
			partCount: 0,
			partDigests: undefined,
			prevIndexPart: 0,
			revision: progress.revision + 1,
		}
		const idx = remainingTables.findIndex((table) => table.name === name)
		if (idx >= 0) remainingTables.splice(idx, 1)
		if (remainingTables.length === 0) progress.walkComplete = true
		tablesCompleted += 1
		await persistProgress(input.s3, progress)
		await persistNightMeta(input.s3, meta)
		if (budgetElapsed() >= input.sealTimeBudgetMs) return false
		if (!(await sealTable(name, stagedTableManifest))) return false
		progress = { ...progress, sealedTables: [...sealedTables] }
		await persistProgress(input.s3, progress)
		return true
	}

	const pickNext = (): PacedD1DiscoveredTable | null => {
		if (progress.currentTable !== null) {
			return (
				remainingTables.find((table) => table.name === progress.currentTable) ??
				null
			)
		}
		return remainingTables[0] ?? null
	}

	const remainingBudget = () => {
		const elapsed = budgetElapsed()
		const walkBudgetLeft =
			input.timeBudgetMs -
			(elapsed - input.priorSealElapsedMs - (sealProgress?.elapsedMs ?? 0))
		const sealBudgetLeft = input.sealTimeBudgetMs - elapsed
		return {
			ms: Math.min(walkBudgetLeft, sealBudgetLeft),
			reason:
				walkBudgetLeft < sealBudgetLeft
					? ('walk-wall-budget' as const)
					: ('seal-wall-budget' as const),
		}
	}

	while (true) {
		const table = pickNext()
		let budget = remainingBudget()
		if (table && budget.ms <= 0) {
			await persistProgress(input.s3, progress)
			await persistNightMeta(input.s3, meta)
			return yieldTick(budget.reason, table.name)
		}

		if (!table) {
			if (
				remainingTables.length ||
				progress.completedTables.some((name) => !sealedTables.has(name))
			) {
				throw new Error('paced D1 cannot publish with unsealed tables')
			}
			await finalizeSourceNight({
				s3: input.s3,
				source: input.source,
				day: input.day,
				schema,
				meta,
				progress,
			})
			manifestWritten = true
			nightSealed = true
			return {
				timeBudgetExhausted: false,
				tablesCompleted,
				manifestWritten,
				nightSealed,
				walkProgress,
				sealProgress: {
					binding: input.source.binding,
					table: null,
					nextPart: null,
					partsValidated: sealProgress?.partsValidated ?? 0,
					partsSealed: sealProgress?.partsSealed ?? 0,
					tablesSealedThisTick: sealProgress?.tablesSealedThisTick ?? 0,
					elapsedMs: sealProgress?.elapsedMs ?? 0,
					phase: 'complete',
					tablesSealed: sealedTables.size,
					totalTables: sealedTables.size,
				},
			}
		}

		const prevTable = prev?.manifest.tables[table.name]
		const mode = resolvePacedD1TableMode({
			day: input.day,
			tableSchemaHash: table.schemaHash,
			prevSchemaHash: prevTable?.schemaHash,
			forceFullBase: meta.forceFullBase,
		})

		// Mid-table resume: keyset cursor set. Walk-complete-pending-finalize:
		// currentTable set, no keyset cursor, partCount > 0 (before-finalize
		// flushed trailing deletes; must not re-walk or those D lines duplicate).
		const sameTable = progress.currentTable === table.name
		const hasCursor =
			sameTable &&
			(progress.lastRowid !== null || progress.lastKey !== undefined)
		const walkCompletePendingFinalize =
			sameTable && !hasCursor && progress.partCount > 0
		const resuming = hasCursor
		const summary = input.tableSummary(table.name)
		let partCount = sameTable ? progress.partCount : 0
		const partDigests = [...(sameTable ? (progress.partDigests ?? []) : [])]
		if (partDigests.length < partCount) {
			const started = Date.now()
			while (partDigests.length < partCount && remainingBudget().ms > 0) {
				partDigests.push(
					await readLegacyPartDigest({
						s3: input.s3,
						day: input.day,
						databaseName: input.source.name,
						table: table.name,
						partIndex: partDigests.length,
					}),
				)
			}
			progress = { ...progress, partDigests }
			await persistProgress(input.s3, progress)
			summary.finalizeMs += Date.now() - started
			budget = remainingBudget()
			if (budget.ms <= 0) return yieldTick(budget.reason, table.name)
		}
		const writer = createTickTableWriter()
		const resumePrevIndexPart = resuming ? progress.prevIndexPart : 0
		let prevIndex: PrevIndexReader | null = null
		const prevIndexPart = () => prevIndex?.resumePart() ?? resumePrevIndexPart
		let tickBytesFlushed = 0
		let stopForByteBudget = false
		const partMaxBytes = input.partMaxBytes ?? d1PacedBackupPartMaxBytes
		const tickByteBudget = input.tickByteBudget

		const flushBufferedPart = async (
			cursor: {
				lastRowid: number | null
				lastKey?: Array<PacedD1EncodedCell>
				pageSize: number
				count: number
				checksum: string
				upserts: number
				deletes: number
			},
			persistMode: 'resume' | 'walk-complete',
		) => {
			if (writer.isEmpty()) return
			const started = Date.now()
			// Single oversized row: still flush alone so the buffer clears.
			const partBytes = writer.bufferedBytes
			const digest = {
				data: await sha256HexOfText(writer.data),
				index: await sha256HexOfText(writer.index),
			}
			await flushTablePart({
				s3: input.s3,
				day: input.day,
				databaseName: input.source.name,
				table: table.name,
				partIndex: partCount,
				data: writer.data,
				index: writer.index,
				digest,
			})
			partCount += 1
			partDigests.push(digest)
			tickBytesFlushed += partBytes
			walkProgress.bytesStaged += partBytes
			writer.clear()
			// Persist after every part. Mid-walk keeps the resume cursor.
			// before-finalize clears the cursor so a crash cannot re-emit the
			// trailing delete lines already in this part.
			progress = {
				...progress,
				// Cursor v2 permits the per-table hash for either key type.
				// The sealed manifest version still depends on the actual keys.
				schemaVersion: pacedD1PrimaryKeySchemaVersion,
				currentTable: table.name,
				currentTableSchemaHash: table.schemaHash,
				lastRowid: persistMode === 'walk-complete' ? null : cursor.lastRowid,
				lastKey: persistMode === 'walk-complete' ? undefined : cursor.lastKey,
				pageSize: cursor.pageSize,
				partialCount: cursor.count,
				partialChecksum: cursor.checksum,
				partialUpserts: cursor.upserts,
				partialDeletes: cursor.deletes,
				partCount,
				partDigests,
				prevIndexPart: persistMode === 'walk-complete' ? 0 : prevIndexPart(),
				revision: progress.revision + 1,
			}
			await persistProgress(input.s3, progress)
			summary.partsStaged += 1
			summary.bytesStaged += partBytes
			await persistNightMeta(input.s3, meta)
			summary.stagingMs += Date.now() - started
			if (tickBytesFlushed >= tickByteBudget) {
				stopForByteBudget = true
			}
		}

		if (walkCompletePendingFinalize) {
			const started = Date.now()
			const hashes = await finalizeTableParts({
				s3: input.s3,
				day: input.day,
				databaseName: input.source.name,
				table: table.name,
				partDigests,
			})
			const selCols = pacedD1WalkColumns(table)
			const tableManifest: PacedD1TableManifest = {
				mode,
				schemaHash: table.schemaHash,
				sql: table.sql,
				cols: selCols,
				pk: table.pk,
				...(table.keyKind ? { keyKind: table.keyKind } : {}),
				declaredPk: table.declaredPk,
				count: progress.partialCount,
				checksum: progress.partialChecksum,
				upserts: progress.partialUpserts,
				deletes: progress.partialDeletes,
				dataSha256: hashes.dataSha256,
				indexSha256: hashes.indexSha256,
			}
			const stagedTableManifest = `${JSON.stringify(tableManifest)}\n`
			summary.finalizeMs += Date.now() - started
			if (!(await completeTable(table.name, stagedTableManifest)))
				return yieldTick('seal-wall-budget', table.name)
			continue
		}

		const hostWalkerOpts = input.walkerOpts ?? {}
		let pageSize = sameTable
			? progress.pageSize
			: (hostWalkerOpts.minPage ?? 50)
		summary.initialPageSize = pageSize
		const walkStarted = Date.now()
		const result = await walkPacedD1Table({
			db: input.db as PacedD1Database,
			table,
			mode,
			prev:
				mode === 'delta' && prevTable
					? {
							schemaHash: prevTable.schemaHash,
							async openIndex() {
								prevIndex = await openPrevIndex({
									s3: input.s3,
									source: input.source,
									prev: prev!,
									table: table.name,
									startPart: resumePrevIndexPart,
								})
								return prevIndex
							},
						}
					: null,
			writer,
			startAfterRowid: resuming ? progress.lastRowid : null,
			startAfterKey: resuming ? progress.lastKey : undefined,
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
				budgetMs: hostWalkerOpts.budgetMs ?? budget.ms,
				budgetBytes: hostWalkerOpts.budgetBytes ?? tickByteBudget,
				shouldStop: () =>
					stopForByteBudget || hostWalkerOpts.shouldStop?.() === true,
				onQueryError: (info) => {
					pageSize = info.pageSize
					summary.finalPageSize = info.pageSize
					hostWalkerOpts.onQueryError?.(info)
					if (info.deferred) {
						console.warn('dr_d1_paced_walk_deferred', {
							binding: input.source.binding,
							table: table.name,
							pageSize,
							errorMessage:
								info.error instanceof Error
									? info.error.message
									: String(info.error),
						})
					}
				},
				onPage: async (info) => {
					pageSize = info.pageSize
					if (info.phase === 'page') {
						summary.finalPageSize = info.pageSize
						summary.pages += 1
						summary.rowsRead += info.rows
						summary.queryMs += info.ms
					}
					if (info.phase !== 'delete') await hostWalkerOpts.onPage?.(info)
					const overCap = writer.bufferedBytes >= partMaxBytes
					const beforeFinalize = info.phase === 'before-finalize'
					if (!overCap && !beforeFinalize) return
					if (writer.isEmpty()) return
					if (beforeFinalize) {
						await flushBufferedPart(info, 'walk-complete')
						return
					}
					if (info.lastRowid !== null || info.lastKey) {
						await flushBufferedPart(info, 'resume')
						return
					}
					// Empty-table / no-rowid mid-cap edge: flush bytes, then
					// mark walk-complete so resume does not reset partCount.
					await flushBufferedPart(info, 'walk-complete')
				},
			},
		})
			.catch((error: unknown) => {
				if (error instanceof D1PacedBackupLeaseLostError) throw error
				throw new Error(
					`paced D1 walk failed: source=${input.source.binding} table=${table.name} pageSize=${pageSize}: ${error instanceof Error ? error.message : String(error)}`,
					{ cause: error },
				)
			})
			.finally(() => {
				summary.walkMs = Date.now() - walkStarted
			})

		meta.queries += result.queries
		meta.rowsRead += result.rowsRead
		walkProgress.rowsRead += result.rowsRead
		meta.d1RowsRead += result.d1RowsRead
		meta.bytesOut += result.bytesOut
		meta.queryMs.push(...result.queryMs)

		if (!writer.isEmpty()) {
			await flushBufferedPart(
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
							lastKey: result.lastKey,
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
			summary.nextPageSize = result.pageSize
			// Parts are immutable. Progress commits the selected digests.
			progress = {
				...progress,
				schemaVersion: pacedD1PrimaryKeySchemaVersion,
				currentTable: table.name,
				currentTableSchemaHash: table.schemaHash,
				lastRowid: result.lastRowid,
				lastKey: result.lastKey,
				pageSize: result.pageSize,
				partialCount: result.count,
				partialChecksum: result.checksum,
				partialUpserts: result.upserts,
				partialDeletes: result.deletes,
				partCount,
				partDigests,
				prevIndexPart: prevIndexPart(),
				revision: progress.revision + 1,
			}
			await persistProgress(input.s3, progress)
			await persistNightMeta(input.s3, meta)
			const reason =
				stopForByteBudget && result.yieldReason !== 'd1-backoff'
					? 'byte-budget'
					: result.yieldReason === 'wall-budget'
						? budget.reason
						: result.yieldReason
			return yieldTick(reason, table.name)
		}

		const finalizeStarted = Date.now()
		const hashes = await finalizeTableParts({
			s3: input.s3,
			day: input.day,
			databaseName: input.source.name,
			table: table.name,
			partDigests,
		})
		const tableManifest: PacedD1TableManifest = {
			...result.manifest,
			dataSha256: hashes.dataSha256,
			indexSha256: hashes.indexSha256,
		}
		const stagedTableManifest = `${JSON.stringify(tableManifest)}\n`
		summary.finalizeMs += Date.now() - finalizeStarted
		if (!(await completeTable(table.name, stagedTableManifest)))
			return yieldTick('seal-wall-budget', table.name)
	}
}

export async function runD1PacedBackupTick(input: {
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
}): Promise<D1PacedBackupTickResult> {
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
		sealProgress: [],
		walkProgress: [],
	})

	if (mode === 'catch-up' && !shouldRunD1PacedBackupCatchUpCron(now)) {
		return empty('outside-nightly-window')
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
	if (sources.length === 0) {
		return empty('sources-unset')
	}

	const lease = await claimD1PacedBackupLease(input.env.APP_DB)
	if (!lease) return empty('lease-held')
	const s3 = guardDrBackupS3Writes(
		input.s3 ?? createDrBackupS3Client(config),
		lease,
	)
	try {
		if (mode === 'nightly' || mode === 'catch-up') {
			const stranded = await findStrandedPacedDay({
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

		const forceFullBase = await choosePacedD1NightMode(s3, day, sources)
		const fullBaseNight = pacedD1ForcesFullBase(day) || forceFullBase
		const timeBudgetMs =
			input.timeBudgetMs ??
			(fullBaseNight
				? d1PacedBackupFullBaseRunTimeBudgetMs
				: mode === 'nightly'
					? d1PacedBackupNightlyDeltaTimeBudgetMs
					: d1PacedBackupRunTimeBudgetMs)
		const sealTimeBudgetMs =
			input.timeBudgetMs ??
			Math.max(timeBudgetMs, d1PacedBackupSealTimeBudgetMs)
		const tickByteBudget =
			input.tickByteBudget ??
			(fullBaseNight
				? d1PacedBackupFullBaseTickByteBudget
				: d1PacedBackupTickByteBudget)
		const startedAtMs = Date.now()

		const bindingsMissing = sources.filter(
			(source) => !resolvePacedD1Binding(input.env, source.binding),
		).length
		let nightsSealed = 0

		const lane = await loadLaneProgress(s3, day)
		const sealProgress: Array<PacedD1SealTickProgress> = []
		const walkProgress: Array<PacedD1WalkTickProgress> = []
		let sourcesWorked = 0
		let tablesCompleted = 0
		let manifestsWritten = 0
		let timeBudgetExhausted = false
		let sealElapsedMs = 0

		const bonusIndex = sources.findIndex(
			(source) => source.name === lane.bonusSource,
		)
		if (lane.bonusSource !== undefined) {
			lane.bonusSource = undefined
			await persistLaneProgress(s3, lane)
		}
		const turns = [
			...(bonusIndex < 0 ? [] : [{ index: bonusIndex, bonus: true }]),
			...sources.map((_, offset) => ({
				index:
					((lane.nextSourceIndex % sources.length) + offset) % sources.length,
				bonus: false,
			})),
		]
		for (const { index, bonus } of turns) {
			const source = sources[index]!
			const db = resolvePacedD1Binding(input.env, source.binding)
			if (!db) {
				continue
			}
			const alreadyManifest = await sourceHasManifest(s3, day, source.name)
			const alreadySealed = alreadyManifest
				? await sourceHasSealedManifest(s3, source, day)
				: false
			if (alreadyManifest && alreadySealed) continue

			const summaries = new Map<string, PacedD1TableTickSummary>()
			let activeTable: string | undefined
			const tableSummary = (table: string) => {
				activeTable = table
				const existing = summaries.get(table)
				if (existing) return existing
				const summary: PacedD1TableTickSummary = {
					rowsRead: 0,
					pages: 0,
					initialPageSize: null,
					finalPageSize: null,
					nextPageSize: null,
					bytesStaged: 0,
					partsStaged: 0,
					queryMs: 0,
					walkMs: 0,
					stagingMs: 0,
					finalizeMs: 0,
					partsValidated: 0,
					partsSealed: 0,
					validateIndexMs: 0,
					copyPartsMs: 0,
					sealMs: 0,
				}
				summaries.set(table, summary)
				return summary
			}
			const logSummaries = (progress?: PacedD1WalkTickProgress) => {
				for (const [table, summary] of summaries) {
					console.info(
						'dr_d1_paced_backup_table_tick',
						JSON.stringify({
							day,
							mode,
							binding: source.binding,
							table,
							bonusTurn: bonus,
							...summary,
							yieldReason: progress
								? progress.currentTable === table
									? progress.yieldReason
									: null
								: table === activeTable
									? 'error'
									: null,
						}),
					)
				}
			}
			const result = await workSourceTick({
				env: input.env,
				s3,
				source,
				db,
				day,
				now,
				startedAtMs,
				timeBudgetMs,
				priorSealElapsedMs: sealElapsedMs,
				forceFullBase,
				sealTimeBudgetMs,
				hasStagingManifest: alreadyManifest,
				walkerOpts: input.walkerOpts,
				partMaxBytes: input.partMaxBytes,
				tickByteBudget,
				tableSummary,
			}).catch(async (error: unknown) => {
				logSummaries()
				if (!bonus && !(error instanceof D1PacedBackupLeaseLostError)) {
					lane.nextSourceIndex = (index + 1) % sources.length
					await persistLaneProgress(s3, lane)
				}
				throw error
			})
			logSummaries(result.walkProgress)
			sourcesWorked += 1
			walkProgress.push(result.walkProgress)
			tablesCompleted += result.tablesCompleted
			if (result.manifestWritten) manifestsWritten += 1
			if (result.nightSealed) nightsSealed += 1
			if (result.sealProgress) {
				sealProgress.push(result.sealProgress)
				sealElapsedMs += result.sealProgress.elapsedMs
			}
			if (!bonus) {
				lane.nextSourceIndex = (index + 1) % sources.length
				if (
					sources.length - bindingsMissing > 1 &&
					(result.walkProgress.yieldReason === 'byte-budget' ||
						result.sealBacklog)
				)
					lane.bonusSource = source.name
				await persistLaneProgress(s3, lane)
			}
			if (result.timeBudgetExhausted) {
				timeBudgetExhausted = true
				break
			}
			if (bonus) break
			const elapsed = Date.now() - startedAtMs
			if (
				elapsed >= sealTimeBudgetMs ||
				elapsed - sealElapsedMs >= timeBudgetMs
			) {
				timeBudgetExhausted = true
				break
			}
		}

		if (sourcesWorked === 0) {
			return { ...empty('already-complete'), bindingsMissing }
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
			sealProgress,
			walkProgress,
		}
		console.info(
			'dr_d1_paced_backup_tick',
			JSON.stringify({ ...tickResult, elapsedMs: Date.now() - startedAtMs }),
		)
		return tickResult
	} finally {
		await lease.release()
	}
}

/**
 * After the nightly window: require staging for today and yesterday's sealed
 * night so a missed seal cannot rot quietly. A source staged tonight but not
 * yet sealed is seal lag: daytime catch-up keeps sealing it, and hourly
 * freshness pages if it is still unsealed after the grace hour.
 */
export async function runD1PacedBackupWatchdogTick(input: {
	env: Env
	now: Date
	s3?: DrBackupS3Client
}): Promise<D1PacedBackupWatchdogResult> {
	const day = formatUtcDay(input.now)
	const expectedSealedDay = day
	const yesterday = utcDayMinus(day, 1)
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
	let sealPending = 0
	let configured = 0
	const missing: Array<string> = []
	for (const source of sources) {
		if (!resolvePacedD1Binding(input.env, source.binding)) continue
		configured += 1
		const hasStaging = await sourceWalkComplete(s3, day, source.name)
		const hasSealedToday = await sourceHasSealedManifest(s3, source, day)
		const hasSealedYesterday = await sourceHasSealedManifest(
			s3,
			source,
			yesterday,
		)
		if (!hasStaging) {
			incomplete += 1
			missingSealed += 1
			missing.push(
				`${source.name}:staging:${day}`,
				`${source.name}:sealed:${day}`,
			)
		} else if (!hasSealedToday) {
			sealPending += 1
		}
		// Yesterday seal is required only when yesterday staging existed (seal
		// lag). The first successful paced night must not page for a missing
		// yesterday that never ran.
		if (!hasSealedYesterday) {
			const yesterdayStaging = await sourceWalkComplete(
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
		reason: ok ? (sealPending > 0 ? 'seal-pending' : 'complete') : undefined,
		incompleteSources: incomplete,
		missingSealedSources: missingSealed,
		sealPendingSources: sealPending,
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
}

/**
 * Hourly check for staged sources that are still waiting to seal: yesterday's
 * always, and today's once catch-up has had until the grace hour to seal them.
 */
export async function runD1PacedFreshnessTick(input: {
	env: Env
	now: Date
	s3?: DrBackupS3Client
}): Promise<D1PacedBackupWatchdogResult> {
	const today = formatUtcDay(input.now)
	const requiredDays = [utcDayMinus(today, 1)]
	if (input.now.getUTCHours() >= d1PacedTodaySealGraceUtcHour) {
		requiredDays.push(today)
	}
	const expectedSealedDay = requiredDays.at(-1)!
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
		for (const sealedDay of requiredDays) {
			if (await sourceHasSealedManifest(s3, source, sealedDay)) continue
			// No staging for that day means the lane never ran it (e.g. just
			// enabled) — do not page. Staging without seal is seal lag.
			if (!(await sourceWalkComplete(s3, sealedDay, source.name))) continue
			missingSealed += 1
			missing.push(`${source.name}:${sealedDay}`)
		}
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
			`paced D1 sealed night missing: ${missing.join(', ')} (${missingSealed} across ${configured} sources)`,
		)
	}
	return result
}
