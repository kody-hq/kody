import * as Effect from 'effect/Effect'
import { recoverThrown } from '#worker/admin/recover-thrown.ts'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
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
	parsePacedD1NightManifest,
	type PacedD1NightManifest,
	type PacedD1RetentionTier,
} from '@kody-internal/shared/backup-d1-paced.ts'
import {
	createPacedD1IndexOrderCheck,
	parsePacedD1IndexLine,
	sha256HexOfBytes,
	sha256HexOfText,
	type PacedD1IndexEntry,
} from '@kody-internal/shared/backup-d1-paced-encode.ts'
import { parsePacedD1PartsPointer } from '@kody-internal/shared/backup-d1-paced-read.ts'
import {
	DrBackupPreconditionFailedError,
	type DrBackupS3Client,
} from '#worker/dr/backup-s3.ts'
import type { PacedD1SourceConfig } from '#worker/dr/d1-paced-backup-sources.ts'

const putImmutable = Effect.fn('d1-paced-backup-seal.putImmutable')(function* (
	s3: DrBackupS3Client,
	key: string,
	body: string | Uint8Array,
	contentType: string,
): Effect.fn.Return<Uint8Array, unknown> {
	const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body
	const tried = yield* Effect.gen(function* () {
		yield* s3.put(key, bytes, { contentType, ifNoneMatch: '*' })
		return { done: true as const, value: bytes }
	}).pipe(
		recoverThrown((error) =>
			Effect.gen(function* () {
				if (!(error instanceof DrBackupPreconditionFailedError))
					return yield* Effect.fail(error)
				const existing = yield* s3.getBytes(key)
				if (!existing) {
					return yield* Effect.fail(
						new Error(`paced D1 sealed object disappeared: ${key}`),
					)
				}
				if (
					existing.byteLength !== bytes.byteLength ||
					!existing.every((value, index) => value === bytes[index])
				) {
					return yield* Effect.fail(
						new Error(`paced D1 sealed object content mismatch: ${key}`),
					)
				}
				return { done: true as const, value: existing }
			}),
		),
	)
	return tried.value
})

const readStagingBytes = Effect.fn('d1-paced-backup-seal.readStagingBytes')(
	function* (input: {
		s3: DrBackupS3Client
		stagingKey: string
	}): Effect.fn.Return<Uint8Array, unknown> {
		const bytes = yield* input.s3.getBytes(input.stagingKey)
		if (!bytes) {
			throw new Error(`paced D1 missing staging object: ${input.stagingKey}`)
		}
		return bytes
	},
)

const verifyMonolithicSha = Effect.fn(
	'd1-paced-backup-seal.verifyMonolithicSha',
)(function* (bytes: Uint8Array, expected: string, label: string) {
	const actual = yield* legacy('sha256HexOfBytes', () =>
		sha256HexOfBytes(bytes),
	)
	if (actual !== expected) {
		throw new Error(
			`paced D1 seal verify failed for ${label}: sha256 ${actual} vs ${expected}`,
		)
	}
})

/**
 * Verify staging digests before writing immutable sealed keys. Writing first
 * and verifying after leaves a poisoned sealed object that blocks every reseal
 * until an operator deletes it by hand.
 */
const sealVerifiedStagingBytes = Effect.fn(
	'd1-paced-backup-seal.sealVerifiedStagingBytes',
)(function* (input: {
	s3: DrBackupS3Client
	stagingKey: string
	sealedKey: string
	contentType: string
	expectedSha: string
	label: string
}): Effect.fn.Return<Uint8Array, unknown> {
	const bytes = yield* readStagingBytes({
		s3: input.s3,
		stagingKey: input.stagingKey,
	})
	yield* verifyMonolithicSha(bytes, input.expectedSha, input.label)
	return yield* putImmutable(
		input.s3,
		input.sealedKey,
		bytes,
		input.contentType,
	)
})

/**
 * Tip keys land only after every part (or monolithic body) is verified and
 * written. A partial seal without both tips must re-enter sealTableArtifacts.
 */
const isTableAlreadySealed = Effect.fn(
	'd1-paced-backup-seal.isTableAlreadySealed',
)(function* (input: {
	s3: DrBackupS3Client
	tier: PacedD1RetentionTier
	databaseId: string
	day: string
	table: string
}): Effect.fn.Return<boolean, unknown> {
	const [data, index] = yield* Effect.all(
		[
			input.s3.head(
				pacedD1SealedDataKey(
					input.tier,
					input.databaseId,
					input.day,
					input.table,
				),
			),
			input.s3.head(
				pacedD1SealedIndexKey(
					input.tier,
					input.databaseId,
					input.day,
					input.table,
				),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return data.exists && index.exists
})

function assertIndexBodyAscending(
	body: string,
	assertAscending: (entry: PacedD1IndexEntry) => void,
) {
	if (body.length === 0) return
	for (const line of body.replace(/\n$/, '').split('\n')) {
		assertAscending(parsePacedD1IndexLine(line))
	}
}

const sealTableArtifacts = Effect.fn('d1-paced-backup-seal.sealTableArtifacts')(
	function* (input: {
		s3: DrBackupS3Client
		source: PacedD1SourceConfig
		day: string
		tier: PacedD1RetentionTier
		table: string
		dataSha256: string
		indexSha256: string
		outOfBudget: () => boolean
	}): Effect.fn.Return<boolean, unknown> {
		const stagingDataKey = pacedD1StagingDataKey(
			input.day,
			input.source.name,
			input.table,
		)
		const stagingIndexKey = pacedD1StagingIndexKey(
			input.day,
			input.source.name,
			input.table,
		)
		const sealedDataKey = pacedD1SealedDataKey(
			input.tier,
			input.source.id,
			input.day,
			input.table,
		)
		const sealedIndexKey = pacedD1SealedIndexKey(
			input.tier,
			input.source.id,
			input.day,
			input.table,
		)

		const stagingDataText = yield* input.s3.getText(stagingDataKey)
		const stagingIndexText = yield* input.s3.getText(stagingIndexKey)
		if (!stagingDataText || !stagingIndexText) {
			throw new Error(
				`paced D1 missing staging data/index for ${input.source.name}.${input.table}`,
			)
		}

		const assertAscending = createPacedD1IndexOrderCheck(
			`${input.source.name}.${input.table} on ${input.day}`,
		)
		const dataPointer = parsePacedD1PartsPointer(stagingDataText.text)
		const indexPointer = parsePacedD1PartsPointer(stagingIndexText.text)
		if (dataPointer || indexPointer) {
			if (
				!dataPointer ||
				!indexPointer ||
				dataPointer.partCount !== indexPointer.partCount ||
				dataPointer.dataSha256 !== indexPointer.dataSha256 ||
				dataPointer.indexSha256 !== indexPointer.indexSha256
			) {
				throw new Error(
					`paced D1 parts pointer mismatch for ${input.source.name}.${input.table}`,
				)
			}
			if (
				dataPointer.dataSha256 !== input.dataSha256 ||
				dataPointer.indexSha256 !== input.indexSha256
			) {
				throw new Error(
					`paced D1 parts pointer digests disagree with manifest for ${input.source.name}.${input.table}`,
				)
			}

			const sealedPartsExist = Effect.fnUntraced(function* (partIndex: number) {
				const [data, index] = yield* Effect.all(
					[
						input.s3.head(
							pacedD1SealedDataPartKey(
								input.tier,
								input.source.id,
								input.day,
								input.table,
								partIndex,
							),
						),
						input.s3.head(
							pacedD1SealedIndexPartKey(
								input.tier,
								input.source.id,
								input.day,
								input.table,
								partIndex,
							),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return data.exists && index.exists
			})

			// Whole index first: a table whose index repeats a rowid must not leave
			// any immutable sealed object behind. A sealed part 0 means an earlier
			// tick already passed this check and started copying.
			const resuming = dataPointer.partCount > 0 && (yield* sealedPartsExist(0))
			for (
				let partIndex = 0;
				!resuming && partIndex < dataPointer.partCount;
				partIndex += 1
			) {
				const indexPart = yield* readStagingBytes({
					s3: input.s3,
					stagingKey: pacedD1StagingIndexPartKey(
						input.day,
						input.source.name,
						input.table,
						partIndex,
					),
				})
				assertIndexBodyAscending(
					new TextDecoder().decode(indexPart),
					assertAscending,
				)
			}

			const dataPartDigests: Array<string> = []
			const indexPartDigests: Array<string> = []
			// Copy at least one part per call so a validation pass that uses the
			// whole budget still seals part 0, and later calls skip validation.
			let copiedPart = false
			for (
				let partIndex = 0;
				partIndex < dataPointer.partCount;
				partIndex += 1
			) {
				const dataExpected = dataPointer.dataPartDigests[partIndex]
				const indexExpected = dataPointer.indexPartDigests[partIndex]
				if (!dataExpected || !indexExpected) {
					throw new Error(
						`paced D1 parts pointer missing digest for ${input.source.name}.${input.table} part ${partIndex}`,
					)
				}
				// Sealed parts are immutable and were verified against these digests
				// before they were written, so a resumed seal skips them.
				if (resuming && (yield* sealedPartsExist(partIndex))) {
					dataPartDigests.push(dataExpected)
					indexPartDigests.push(indexExpected)
					continue
				}
				if (copiedPart && input.outOfBudget()) return false
				// Sequential: verify-before-write one part body at a time (large
				// APP/AUDIT parts previously spiked when data+index loaded together).
				const dataPart = yield* sealVerifiedStagingBytes({
					s3: input.s3,
					stagingKey: pacedD1StagingDataPartKey(
						input.day,
						input.source.name,
						input.table,
						partIndex,
					),
					sealedKey: pacedD1SealedDataPartKey(
						input.tier,
						input.source.id,
						input.day,
						input.table,
						partIndex,
					),
					contentType: 'text/tab-separated-values',
					expectedSha: dataExpected,
					label: `${input.source.name}.${input.table} data part ${partIndex}`,
				})
				dataPartDigests.push(
					yield* legacy('sha256HexOfBytes', () => sha256HexOfBytes(dataPart)),
				)

				const indexPart = yield* sealVerifiedStagingBytes({
					s3: input.s3,
					stagingKey: pacedD1StagingIndexPartKey(
						input.day,
						input.source.name,
						input.table,
						partIndex,
					),
					sealedKey: pacedD1SealedIndexPartKey(
						input.tier,
						input.source.id,
						input.day,
						input.table,
						partIndex,
					),
					contentType: 'text/tab-separated-values',
					expectedSha: indexExpected,
					label: `${input.source.name}.${input.table} index part ${partIndex}`,
				})
				indexPartDigests.push(
					yield* legacy('sha256HexOfBytes', () => sha256HexOfBytes(indexPart)),
				)
				copiedPart = true
			}

			const dataSha256 = yield* legacy('sha256HexOfText', () =>
				sha256HexOfText(`${dataPartDigests.join('\n')}\n`),
			)
			const indexSha256 = yield* legacy('sha256HexOfText', () =>
				sha256HexOfText(`${indexPartDigests.join('\n')}\n`),
			)
			if (
				dataSha256 !== input.dataSha256 ||
				indexSha256 !== input.indexSha256
			) {
				throw new Error(
					`paced D1 sealed parts chain digest mismatch for ${input.source.name}.${input.table}`,
				)
			}

			yield* Effect.all(
				[
					putImmutable(
						input.s3,
						sealedDataKey,
						stagingDataText.text,
						'application/json',
					),
					putImmutable(
						input.s3,
						sealedIndexKey,
						stagingIndexText.text,
						'application/json',
					),
				],
				{ concurrency: 'unbounded' },
			)
			return true
		}

		assertIndexBodyAscending(stagingIndexText.text, assertAscending)

		// Legacy monolithic staging bodies (pre-parts-pointer nights). Sequential
		// verify-before-write so reseal never holds data+index together.
		// Remove when: no retained backup night uses monolithic staging bodies.
		yield* sealVerifiedStagingBytes({
			s3: input.s3,
			stagingKey: stagingDataKey,
			sealedKey: sealedDataKey,
			contentType: 'text/tab-separated-values',
			expectedSha: input.dataSha256,
			label: `${input.source.name}.${input.table} data`,
		})
		yield* sealVerifiedStagingBytes({
			s3: input.s3,
			stagingKey: stagingIndexKey,
			sealedKey: sealedIndexKey,
			contentType: 'text/tab-separated-values',
			expectedSha: input.indexSha256,
			label: `${input.source.name}.${input.table} index`,
		})
		return true
	},
)

export type SealPacedD1SourceNightResult = {
	day: string
	databaseName: string
	databaseId: string
	tier: PacedD1RetentionTier
	manifestKey: string
	alreadySealed: boolean
	tablesSealed: number
	/** False when a time budget stopped the seal before the sealed manifest. */
	complete: boolean
}

/**
 * Copy a finished staging night to the immutable sealed prefix. Idempotent:
 * existing sealed objects must byte-match (If-None-Match: *). Tables whose
 * sealed data+index tip keys already exist are skipped so a budgeted resume
 * does not re-verify prior work. Table copies can span ticks — pass
 * `timeBudgetMs` so catch-up does not OOM/timeout while sealing a large APP
 * night. A parted table can also stop between parts and resume next tick, so
 * one large table never needs a tick longer than the budget; the sealed
 * manifest is written only when every table has been copied.
 */
export const sealPacedD1SourceNight = Effect.fn(
	'd1-paced-backup-seal.sealPacedD1SourceNight',
)(function* (input: {
	s3: DrBackupS3Client
	source: PacedD1SourceConfig
	day: string
	manifest?: PacedD1NightManifest
	startedAtMs?: number
	timeBudgetMs?: number
}): Effect.fn.Return<SealPacedD1SourceNightResult, unknown> {
	const tier = pacedD1RetentionTierForDay(input.day)
	const sealedManifestKey = pacedD1SealedManifestKey(
		tier,
		input.source.id,
		input.day,
	)
	const existingSealed = yield* input.s3.head(sealedManifestKey)
	const startedAtMs = input.startedAtMs ?? (yield* Clock.currentTimeMillis)
	const timeBudgetMs = input.timeBudgetMs

	let manifest = input.manifest
	let manifestBody: string
	if (manifest) {
		manifestBody = `${JSON.stringify(manifest, null, 1)}\n`
	} else {
		const staging = yield* input.s3.getText(
			pacedD1StagingManifestKey(input.day, input.source.name),
		)
		if (!staging) {
			throw new Error(
				`paced D1 missing staging manifest for ${input.source.name} on ${input.day}`,
			)
		}
		manifest = parsePacedD1NightManifest(JSON.parse(staging.text))
		manifestBody = staging.text.endsWith('\n')
			? staging.text
			: `${staging.text}\n`
	}

	if (
		manifest.day !== input.day ||
		manifest.databaseName !== input.source.name ||
		manifest.databaseId.toLowerCase() !== input.source.id.toLowerCase()
	) {
		throw new Error(
			`paced D1 seal identity mismatch for ${input.source.name} on ${input.day}`,
		)
	}

	const wallClock = yield* Clock.Clock
	const outOfBudget = () =>
		timeBudgetMs !== undefined &&
		wallClock.currentTimeMillisUnsafe() - startedAtMs >= timeBudgetMs
	const incomplete = (tablesSealed: number) => ({
		day: input.day,
		databaseName: input.source.name,
		databaseId: input.source.id,
		tier,
		manifestKey: sealedManifestKey,
		alreadySealed: existingSealed.exists,
		tablesSealed,
		complete: false,
	})
	let tablesSealed = 0
	for (const [table, tableManifest] of Object.entries(manifest.tables)) {
		// Skip tip-complete tables before the budget check so a mid-night
		// resume does not burn the tick re-verifying already-sealed work.
		if (
			yield* isTableAlreadySealed({
				s3: input.s3,
				tier,
				databaseId: input.source.id,
				day: input.day,
				table,
			})
		) {
			tablesSealed += 1
			continue
		}
		if (outOfBudget()) return incomplete(tablesSealed)
		const tableSealed = yield* sealTableArtifacts({
			s3: input.s3,
			source: input.source,
			day: input.day,
			tier,
			table,
			dataSha256: tableManifest.dataSha256,
			indexSha256: tableManifest.indexSha256,
			outOfBudget,
		})
		if (!tableSealed) return incomplete(tablesSealed)
		tablesSealed += 1
	}

	yield* putImmutable(
		input.s3,
		sealedManifestKey,
		manifestBody,
		'application/json',
	)

	return {
		day: input.day,
		databaseName: input.source.name,
		databaseId: input.source.id,
		tier,
		manifestKey: sealedManifestKey,
		alreadySealed: existingSealed.exists,
		tablesSealed,
		complete: true,
	}
})

/**
 * Assemble sealed (or staging) table data into a single TSV body. When the
 * object is a parts pointer, concatenates part files in order and verifies
 * the chain digest against the expected sha.
 */
export const loadPacedD1TableDataBody = Effect.fn(
	'd1-paced-backup-seal.loadPacedD1TableDataBody',
)(function* (input: {
	s3: DrBackupS3Client
	location: 'sealed' | 'staging'
	day: string
	databaseName: string
	databaseId: string
	table: string
	expectedSha256: string
	kind: 'data' | 'index'
}): Effect.fn.Return<string, unknown> {
	const tier = pacedD1RetentionTierForDay(input.day)
	const key =
		input.location === 'sealed'
			? input.kind === 'data'
				? pacedD1SealedDataKey(tier, input.databaseId, input.day, input.table)
				: pacedD1SealedIndexKey(tier, input.databaseId, input.day, input.table)
			: input.kind === 'data'
				? pacedD1StagingDataKey(input.day, input.databaseName, input.table)
				: pacedD1StagingIndexKey(input.day, input.databaseName, input.table)

	const text = yield* input.s3.getText(key)
	if (!text) {
		throw new Error(`paced D1 missing ${input.kind} artifact at ${key}`)
	}
	const pointer = parsePacedD1PartsPointer(text.text)
	if (!pointer) {
		const sha = yield* legacy('sha256HexOfText', () =>
			sha256HexOfText(text.text),
		)
		if (sha !== input.expectedSha256) {
			throw new Error(
				`paced D1 ${input.kind} sha256 mismatch for ${input.databaseName}.${input.table}`,
			)
		}
		return text.text
	}

	const expectedChain =
		input.kind === 'data' ? pointer.dataSha256 : pointer.indexSha256
	if (expectedChain !== input.expectedSha256) {
		throw new Error(
			`paced D1 parts pointer ${input.kind} digest disagrees with manifest for ${input.databaseName}.${input.table}`,
		)
	}

	const digests: Array<string> = []
	const chunks: Array<Uint8Array> = []
	for (let partIndex = 0; partIndex < pointer.partCount; partIndex += 1) {
		const partKey =
			input.location === 'sealed'
				? input.kind === 'data'
					? pacedD1SealedDataPartKey(
							tier,
							input.databaseId,
							input.day,
							input.table,
							partIndex,
						)
					: pacedD1SealedIndexPartKey(
							tier,
							input.databaseId,
							input.day,
							input.table,
							partIndex,
						)
				: input.kind === 'data'
					? pacedD1StagingDataPartKey(
							input.day,
							input.databaseName,
							input.table,
							partIndex,
						)
					: pacedD1StagingIndexPartKey(
							input.day,
							input.databaseName,
							input.table,
							partIndex,
						)
		const bytes = yield* input.s3.getBytes(partKey)
		if (!bytes) {
			throw new Error(
				`paced D1 missing ${input.kind} part ${partIndex} at ${partKey}`,
			)
		}
		const digest = yield* legacy('sha256HexOfBytes', () =>
			sha256HexOfBytes(bytes),
		)
		const expected =
			input.kind === 'data'
				? pointer.dataPartDigests[partIndex]
				: pointer.indexPartDigests[partIndex]
		if (digest !== expected) {
			throw new Error(
				`paced D1 ${input.kind} part ${partIndex} digest mismatch for ${input.databaseName}.${input.table}`,
			)
		}
		digests.push(digest)
		chunks.push(bytes)
	}
	const chainSha = yield* legacy('sha256HexOfText', () =>
		sha256HexOfText(`${digests.join('\n')}\n`),
	)
	if (chainSha !== input.expectedSha256) {
		throw new Error(
			`paced D1 ${input.kind} parts chain digest mismatch for ${input.databaseName}.${input.table}`,
		)
	}
	let total = 0
	for (const chunk of chunks) total += chunk.byteLength
	const out = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		out.set(chunk, offset)
		offset += chunk.byteLength
	}
	return new TextDecoder().decode(out)
})
