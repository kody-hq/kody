import {
	pacedD1RetentionTierForDay,
	pacedD1SealedDataKey,
	pacedD1SealedDataPartKey,
	pacedD1SealedIndexKey,
	pacedD1SealedIndexPartKey,
	pacedD1SealedManifestKey,
	pacedD1StagingDataKey,
	pacedD1StagingDataPartKey,
	pacedD1StagingIndexKey,
	pacedD1StagingIndexPartKey,
	pacedD1StagingManifestKey,
	pacedD1StagingPrefix,
	parsePacedD1NightManifest,
	type PacedD1NightManifest,
	type PacedD1TableManifest,
} from '@kody-internal/shared/backup-d1-paced.ts'
import {
	createPacedD1IndexOrderCheck,
	formatPacedD1IndexLine,
	parsePacedD1IndexLine,
	sha256HexOfBytes,
	sha256HexOfText,
} from '@kody-internal/shared/backup-d1-paced-encode.ts'
import { parsePacedD1PartsPointer } from '@kody-internal/shared/backup-d1-paced-read.ts'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import {
	DrBackupPreconditionFailedError,
	type DrBackupS3Client,
} from '#worker/dr/backup-s3.ts'
import type { PacedD1SourceConfig } from '#worker/dr/d1-paced-backup-sources.ts'

export function pacedD1SealProgressKey(day: string, sourceName: string) {
	return `${pacedD1StagingPrefix(day, sourceName)}seal-progress-v1.json`
}

type SealCursor = {
	manifestSha256: string
	tableIndex: number
	phase: 'table' | 'validate-index' | 'copy-parts'
	partIndex: number
	previousIndexLine: string | null
}

function readCursor(
	raw: string | undefined,
	manifestSha256: string,
	tableCount: number,
): SealCursor {
	const start: SealCursor = {
		manifestSha256,
		tableIndex: 0,
		phase: 'table',
		partIndex: 0,
		previousIndexLine: null,
	}
	if (raw === undefined) return start
	const value: unknown = JSON.parse(raw)
	if (!isRecord(value) || value.manifestSha256 !== manifestSha256) {
		throw new Error('paced D1 seal cursor does not match the staging manifest')
	}
	const { phase, tableIndex, partIndex, previousIndexLine } = value
	if (
		(phase !== 'table' &&
			phase !== 'validate-index' &&
			phase !== 'copy-parts') ||
		typeof tableIndex !== 'number' ||
		!Number.isSafeInteger(tableIndex) ||
		tableIndex < 0 ||
		tableIndex > tableCount ||
		typeof partIndex !== 'number' ||
		!Number.isSafeInteger(partIndex) ||
		partIndex < 0 ||
		(previousIndexLine !== null && typeof previousIndexLine !== 'string') ||
		(phase === 'table' && partIndex !== 0) ||
		(phase !== 'validate-index' && previousIndexLine !== null) ||
		(tableIndex === tableCount && phase !== 'table')
	) {
		throw new Error('paced D1 seal cursor has an invalid shape')
	}
	return { manifestSha256, tableIndex, phase, partIndex, previousIndexLine }
}

async function verifyBytes(
	bytes: Uint8Array | null,
	expectedSha: string,
	key: string,
) {
	if (!bytes) throw new Error(`paced D1 missing object: ${key}`)
	const actual = await sha256HexOfBytes(bytes)
	if (actual !== expectedSha) {
		throw new Error(
			`paced D1 seal verify failed for ${key}: sha256 ${actual} vs ${expectedSha}`,
		)
	}
	return bytes
}

async function tryPutImmutable(
	s3: DrBackupS3Client,
	key: string,
	body: string | Uint8Array,
	contentType: string,
) {
	try {
		await s3.put(key, body, { contentType, ifNoneMatch: '*' })
		return true
	} catch (error) {
		if (!(error instanceof DrBackupPreconditionFailedError)) throw error
		return false
	}
}

async function sealBytes(
	s3: DrBackupS3Client,
	stagingKey: string,
	sealedKey: string,
	expectedSha: string,
) {
	if (!(await s3.head(sealedKey)).exists) {
		const bytes = await verifyBytes(
			await s3.getBytes(stagingKey),
			expectedSha,
			stagingKey,
		)
		if (
			await tryPutImmutable(s3, sealedKey, bytes, 'text/tab-separated-values')
		) {
			return
		}
	}
	await verifyBytes(await s3.getBytes(sealedKey), expectedSha, sealedKey)
}

async function sealJson(s3: DrBackupS3Client, key: string, body: string) {
	if (
		!(await s3.head(key)).exists &&
		(await tryPutImmutable(s3, key, body, 'application/json'))
	) {
		return
	}
	if ((await s3.getText(key))?.text !== body) {
		throw new Error(`paced D1 sealed object content mismatch: ${key}`)
	}
}

function checkIndex(body: string, label: string, previous: string | null) {
	const assertAscending = createPacedD1IndexOrderCheck(label)
	if (previous !== null) assertAscending(parsePacedD1IndexLine(previous))
	let lastEntry: ReturnType<typeof parsePacedD1IndexLine> | undefined
	for (let start = 0; start < body.length;) {
		const newline = body.indexOf('\n', start)
		const line = newline < 0 ? body.slice(start) : body.slice(start, newline)
		lastEntry = parsePacedD1IndexLine(line)
		assertAscending(lastEntry)
		if (newline < 0) break
		start = newline + 1
	}
	return lastEntry ? formatPacedD1IndexLine(lastEntry).trimEnd() : previous
}

async function verifyLegacyIndex(
	s3: DrBackupS3Client,
	key: string,
	label: string,
) {
	const stagedIndex = await s3.getText(key)
	if (!stagedIndex)
		throw new Error(`paced D1 missing staging index for ${label}`)
	checkIndex(stagedIndex.text, label, null)
}

async function readPointer(s3: DrBackupS3Client, key: string) {
	const raw = await s3.getText(key)
	if (!raw) throw new Error(`paced D1 missing staging object: ${key}`)
	const pointer = parsePacedD1PartsPointer(raw.text)
	return pointer ? { pointer, text: raw.text } : null
}

export type PacedD1SealTickProgress = {
	binding: PacedD1SourceConfig['binding']
	phase: SealCursor['phase'] | 'walk' | 'manifest' | 'complete'
	table: string | null
	nextPart: number | null
	partsValidated: number
	partsSealed: number
	tablesSealed: number
	tablesSealedThisTick: number
	totalTables: number
	elapsedMs: number
}

export type PacedD1TableSealMetrics = {
	partsValidated: number
	partsSealed: number
	validateIndexMs: number
	copyPartsMs: number
	sealMs: number
}

export async function sealPacedD1SourceNight(input: {
	s3: DrBackupS3Client
	source: PacedD1SourceConfig
	day: string
	manifest?: PacedD1NightManifest
	startedAtMs?: number
	timeBudgetMs?: number
	tableMetrics?: (table: string) => PacedD1TableSealMetrics
}): Promise<PacedD1SealTickProgress & { complete: boolean }> {
	const { s3, source, day } = input
	const startedAtMs = input.startedAtMs ?? Date.now()
	const staging = input.manifest
		? { text: `${JSON.stringify(input.manifest, null, 1)}\n` }
		: await s3.getText(pacedD1StagingManifestKey(day, source.name))
	if (!staging) {
		throw new Error(
			`paced D1 missing staging manifest for ${source.name} on ${day}`,
		)
	}
	const manifest =
		input.manifest ?? parsePacedD1NightManifest(JSON.parse(staging.text))
	if (
		manifest.day !== day ||
		manifest.databaseName !== source.name ||
		manifest.databaseId.toLowerCase() !== source.id.toLowerCase()
	) {
		throw new Error(
			`paced D1 seal identity mismatch for ${source.name} on ${day}`,
		)
	}
	return sealPacedD1Tables({
		...input,
		startedAtMs,
		tables: Object.entries(manifest.tables),
		cursorKey: pacedD1SealProgressKey(day, source.name),
		checkpointText: staging.text,
		publishNight: true,
	})
}

export function sealPacedD1WalkTable(input: {
	s3: DrBackupS3Client
	source: PacedD1SourceConfig
	day: string
	table: string
	stagedTableManifest: string
	startedAtMs: number
	timeBudgetMs: number
	tableMetrics?: (table: string) => PacedD1TableSealMetrics
}) {
	return sealPacedD1Tables({
		...input,
		tables: [
			[
				input.table,
				JSON.parse(input.stagedTableManifest) as PacedD1TableManifest,
			],
		],
		cursorKey: `${pacedD1StagingPrefix(input.day, input.source.name)}table-seals/${encodeURIComponent(input.table)}.json`,
		checkpointText: input.stagedTableManifest,
	})
}

export async function publishPacedD1NightManifest(input: {
	s3: DrBackupS3Client
	source: PacedD1SourceConfig
	day: string
	text: string
}) {
	await sealJson(
		input.s3,
		pacedD1SealedManifestKey(
			pacedD1RetentionTierForDay(input.day),
			input.source.id,
			input.day,
		),
		input.text.endsWith('\n') ? input.text : `${input.text}\n`,
	)
}

async function sealPacedD1Tables(input: {
	s3: DrBackupS3Client
	source: PacedD1SourceConfig
	day: string
	startedAtMs: number
	timeBudgetMs?: number
	tables: Array<[string, PacedD1TableManifest]>
	cursorKey: string
	checkpointText: string
	publishNight?: boolean
	tableMetrics?: (table: string) => PacedD1TableSealMetrics
}): Promise<PacedD1SealTickProgress & { complete: boolean }> {
	const { s3, source, day, cursorKey, tables } = input
	const tier = pacedD1RetentionTierForDay(day)
	const sealStartedAtMs = Date.now()
	const outOfBudget = () =>
		input.timeBudgetMs !== undefined &&
		Date.now() - input.startedAtMs >= input.timeBudgetMs
	const savedCursor = await s3.getText(cursorKey)
	let cursorEtag = savedCursor?.etag ?? null
	if (savedCursor && !cursorEtag) {
		throw new Error('paced D1 seal cursor has no ETag')
	}
	const cursor = readCursor(
		savedCursor?.text,
		await sha256HexOfText(input.checkpointText),
		tables.length,
	)
	let partsValidated = 0
	let partsSealed = 0
	const firstTableIndex = cursor.tableIndex
	const result = (complete: boolean) => ({
		binding: source.binding,
		phase: complete
			? ('complete' as const)
			: cursor.tableIndex === tables.length
				? ('manifest' as const)
				: cursor.phase,
		table: tables[cursor.tableIndex]?.[0] ?? null,
		nextPart: cursor.phase === 'table' ? null : cursor.partIndex,
		partsValidated,
		partsSealed,
		tablesSealed: cursor.tableIndex,
		tablesSealedThisTick: cursor.tableIndex - firstTableIndex,
		totalTables: tables.length,
		elapsedMs: Date.now() - sealStartedAtMs,
		complete,
	})
	const checkpoint = async () => {
		const { etag } = await s3.put(cursorKey, `${JSON.stringify(cursor)}\n`, {
			contentType: 'application/json',
			...(cursorEtag ? { ifMatch: cursorEtag } : { ifNoneMatch: '*' }),
		})
		if (!etag) throw new Error('paced D1 seal cursor write returned no ETag')
		cursorEtag = etag
		return outOfBudget()
	}
	const advanceTable = () => {
		cursor.tableIndex += 1
		cursor.phase = 'table'
		cursor.partIndex = 0
		cursor.previousIndexLine = null
		return checkpoint().then(
			(expired) => expired && input.publishNight === true,
		)
	}

	for (
		let tableEntry = tables[cursor.tableIndex];
		tableEntry;
		tableEntry = tables[cursor.tableIndex]
	) {
		const [table, expected] = tableEntry
		const metrics = input.tableMetrics?.(table)
		const tableStarted = Date.now()
		let phaseStarted = tableStarted
		let metricPhase: 'validateIndexMs' | 'copyPartsMs' | undefined
		const setMetricPhase = (next?: typeof metricPhase) => {
			const now = Date.now()
			if (metrics && metricPhase) metrics[metricPhase] += now - phaseStarted
			phaseStarted = now
			metricPhase = next
		}
		try {
			const label = `${source.name}.${table} on ${day}`
			const stagingDataKey = pacedD1StagingDataKey(day, source.name, table)
			const stagingIndexKey = pacedD1StagingIndexKey(day, source.name, table)
			const dataKey = pacedD1SealedDataKey(tier, source.id, day, table)
			const indexKey = pacedD1SealedIndexKey(tier, source.id, day, table)

			if (cursor.phase === 'table') {
				const [data, index] = await Promise.all([
					s3.head(dataKey),
					s3.head(indexKey),
				])
				if (data.exists && index.exists) {
					if (await advanceTable()) return result(false)
					continue
				}
			}

			const data = await readPointer(s3, stagingDataKey)
			const index = await readPointer(s3, stagingIndexKey)
			if (!data && !index && cursor.phase === 'table') {
				setMetricPhase('validateIndexMs')
				await verifyLegacyIndex(s3, stagingIndexKey, label)
				setMetricPhase('copyPartsMs')
				await sealBytes(s3, stagingDataKey, dataKey, expected.dataSha256)
				await sealBytes(s3, stagingIndexKey, indexKey, expected.indexSha256)
				setMetricPhase()
				if (await advanceTable()) return result(false)
				continue
			}
			if (
				!data ||
				!index ||
				data.pointer.partCount !== index.pointer.partCount ||
				data.pointer.dataSha256 !== expected.dataSha256 ||
				index.pointer.dataSha256 !== expected.dataSha256 ||
				data.pointer.indexSha256 !== expected.indexSha256 ||
				index.pointer.indexSha256 !== expected.indexSha256 ||
				!data.pointer.dataPartDigests.every(
					(digest, i) => digest === index.pointer.dataPartDigests[i],
				) ||
				!data.pointer.indexPartDigests.every(
					(digest, i) => digest === index.pointer.indexPartDigests[i],
				)
			) {
				throw new Error(`paced D1 parts pointer mismatch for ${label}`)
			}
			const { partCount, dataPartDigests, indexPartDigests } = data.pointer
			if (
				cursor.partIndex > partCount ||
				(await sha256HexOfText(`${dataPartDigests.join('\n')}\n`)) !==
					expected.dataSha256 ||
				(await sha256HexOfText(`${indexPartDigests.join('\n')}\n`)) !==
					expected.indexSha256
			) {
				throw new Error(`paced D1 parts chain digest mismatch for ${label}`)
			}
			if (cursor.phase === 'table') cursor.phase = 'validate-index'
			if (cursor.phase === 'validate-index') {
				setMetricPhase('validateIndexMs')
				// Validate ordering across the whole index before copying any part.
				while (cursor.partIndex < partCount) {
					const part = cursor.partIndex
					const key = pacedD1StagingIndexPartKey(day, source.name, table, part)
					const bytes = await verifyBytes(
						await s3.getBytes(key),
						indexPartDigests[part]!,
						key,
					)
					cursor.previousIndexLine = checkIndex(
						new TextDecoder().decode(bytes),
						label,
						cursor.previousIndexLine,
					)
					cursor.partIndex += 1
					partsValidated += 1
					if (metrics) metrics.partsValidated += 1
					const validatedTable = cursor.partIndex === partCount
					if (validatedTable) {
						cursor.phase = 'copy-parts'
						cursor.partIndex = 0
						cursor.previousIndexLine = null
					}
					if (await checkpoint()) return result(false)
					if (validatedTable) break
				}
			}
			setMetricPhase('copyPartsMs')
			while (cursor.partIndex < partCount) {
				const part = cursor.partIndex
				await sealBytes(
					s3,
					pacedD1StagingDataPartKey(day, source.name, table, part),
					pacedD1SealedDataPartKey(tier, source.id, day, table, part),
					dataPartDigests[part]!,
				)
				await sealBytes(
					s3,
					pacedD1StagingIndexPartKey(day, source.name, table, part),
					pacedD1SealedIndexPartKey(tier, source.id, day, table, part),
					indexPartDigests[part]!,
				)
				cursor.partIndex += 1
				partsSealed += 1
				if (metrics) metrics.partsSealed += 1
				if (await checkpoint()) return result(false)
			}
			await sealJson(s3, dataKey, data.text)
			await sealJson(s3, indexKey, index.text)
			setMetricPhase()
			if (await advanceTable()) return result(false)
		} finally {
			setMetricPhase()
			if (metrics) metrics.sealMs += Date.now() - tableStarted
		}
	}

	if (input.publishNight) {
		await publishPacedD1NightManifest({
			s3,
			source,
			day,
			text: input.checkpointText,
		})
	}
	return result(true)
}
