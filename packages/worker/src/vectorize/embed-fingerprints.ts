import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import {
	CAPABILITY_EMBEDDING_DIMENSIONS,
	CAPABILITY_EMBEDDING_MODEL,
	truncateEmbeddingInput,
} from './embedding.ts'

/**
 * Bump when the Vectorize metadata contract changes in a way that requires
 * every stored vector to be rewritten even if embed text is unchanged.
 */
export const vectorEmbedFingerprintVersion = 1

export function hasVectorEmbedFingerprintDb(
	env: Env,
): env is Env & { APP_DB: D1Database } {
	return typeof env.APP_DB?.prepare === 'function'
}

export function vectorEmbedFingerprintKey(userId: OwnerId, vectorId: string) {
	return `${userId}\0${vectorId}`
}

export function canonicalizeVectorEmbedMetadata(
	metadata: Record<string, VectorizeVectorMetadata> | undefined,
) {
	if (!metadata) return ''
	return JSON.stringify(
		Object.fromEntries(
			Object.keys(metadata)
				.sort()
				.map((key) => [key, metadata[key]]),
		),
	)
}

export const vectorEmbedContentHash = Effect.fn('vectorize.contentHash')(
	function* (input: {
		text: string
		metadata?: Record<string, VectorizeVectorMetadata>
	}) {
		const material = [
			CAPABILITY_EMBEDDING_MODEL,
			String(CAPABILITY_EMBEDDING_DIMENSIONS),
			String(vectorEmbedFingerprintVersion),
			truncateEmbeddingInput(input.text),
			canonicalizeVectorEmbedMetadata(input.metadata),
		].join('\0')
		return yield* legacy('vectorize.sha256Hex', () => sha256Hex(material))
	},
)

export const readVectorEmbedFingerprints = Effect.fn(
	'vectorize.readFingerprints',
)(function* (input: {
	db: D1Database
	keys: ReadonlyArray<{ userId: OwnerId; vectorId: string }>
}) {
	const found = new Map<string, string>()
	if (input.keys.length === 0) return found
	const chunkSize = 32
	for (let offset = 0; offset < input.keys.length; offset += chunkSize) {
		const chunk = input.keys.slice(offset, offset + chunkSize)
		const placeholders = chunk.map(() => '(?, ?)').join(', ')
		const rows = yield* d1('vectorize.selectFingerprints', () =>
			input.db
				.prepare(
					`SELECT user_id, vector_id, content_hash
				FROM vector_embed_fingerprints
				WHERE (user_id, vector_id) IN (${placeholders})`,
				)
				.bind(...chunk.flatMap((key) => [key.userId, key.vectorId]))
				.all<{
					user_id: OwnerId
					vector_id: string
					content_hash: string
				}>(),
		)
		for (const row of rows.results ?? []) {
			found.set(
				vectorEmbedFingerprintKey(row.user_id, row.vector_id),
				row.content_hash,
			)
		}
	}
	return found
})

export const writeVectorEmbedFingerprints = Effect.fn(
	'vectorize.writeFingerprints',
)(function* (input: {
	db: D1Database
	rows: ReadonlyArray<{
		userId: OwnerId
		vectorId: string
		contentHash: string
	}>
}) {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	for (const row of input.rows) {
		yield* d1('vectorize.upsertFingerprint', () =>
			input.db
				.prepare(
					`INSERT INTO vector_embed_fingerprints (
					user_id, vector_id, content_hash, updated_at
				) VALUES (?, ?, ?, ?)
				ON CONFLICT(user_id, vector_id) DO UPDATE SET
					content_hash = excluded.content_hash,
					updated_at = excluded.updated_at`,
				)
				.bind(row.userId, row.vectorId, row.contentHash, now)
				.run(),
		)
	}
})

export const deleteVectorEmbedFingerprint = Effect.fn(
	'vectorize.deleteFingerprint',
)(function* (input: { db: D1Database; vectorId: string }) {
	yield* d1('vectorize.deleteFingerprintRow', () =>
		input.db
			.prepare(`DELETE FROM vector_embed_fingerprints WHERE vector_id = ?`)
			.bind(input.vectorId)
			.run(),
	)
})

export const tryReadVectorEmbedFingerprints = Effect.fn(
	'vectorize.tryReadFingerprints',
)(function* (input: {
	env: Env
	keys: ReadonlyArray<{ userId: OwnerId; vectorId: string }>
}) {
	if (!hasVectorEmbedFingerprintDb(input.env)) return null
	return yield* readVectorEmbedFingerprints({
		db: input.env.APP_DB,
		keys: input.keys,
	}).pipe(Effect.orElseSucceed(() => null))
})

export const tryWriteVectorEmbedFingerprints = Effect.fn(
	'vectorize.tryWriteFingerprints',
)(function* (input: {
	env: Env
	rows: ReadonlyArray<{
		userId: OwnerId
		vectorId: string
		contentHash: string
	}>
}) {
	if (!hasVectorEmbedFingerprintDb(input.env) || input.rows.length === 0) return
	// Fail-open: a derived skip cache must not break upsert or delete.
	yield* writeVectorEmbedFingerprints({
		db: input.env.APP_DB,
		rows: input.rows,
	}).pipe(Effect.ignore)
})

export const tryDeleteVectorEmbedFingerprint = Effect.fn(
	'vectorize.tryDeleteFingerprint',
)(function* (input: { env: Env; vectorId: string }) {
	if (!hasVectorEmbedFingerprintDb(input.env)) return
	// Fail-open: a derived skip cache must not break upsert or delete.
	yield* deleteVectorEmbedFingerprint({
		db: input.env.APP_DB,
		vectorId: input.vectorId,
	}).pipe(Effect.ignore)
})

export const shouldSkipVectorEmbed = Effect.fn('vectorize.shouldSkipEmbedding')(
	function* (input: {
		env: Env
		userId: OwnerId
		vectorId: string
		text: string
		metadata?: Record<string, VectorizeVectorMetadata>
	}) {
		const existing = yield* tryReadVectorEmbedFingerprints({
			env: input.env,
			keys: [{ userId: input.userId, vectorId: input.vectorId }],
		})
		if (!existing) return false
		const hash = yield* vectorEmbedContentHash({
			text: input.text,
			metadata: input.metadata,
		})
		return (
			existing.get(vectorEmbedFingerprintKey(input.userId, input.vectorId)) ===
			hash
		)
	},
)

export const recordVectorEmbedFingerprint = Effect.fn(
	'vectorize.recordFingerprint',
)(function* (input: {
	env: Env
	userId: OwnerId
	vectorId: string
	text: string
	metadata?: Record<string, VectorizeVectorMetadata>
}) {
	if (!hasVectorEmbedFingerprintDb(input.env)) return
	yield* tryWriteVectorEmbedFingerprints({
		env: input.env,
		rows: [
			{
				userId: input.userId,
				vectorId: input.vectorId,
				contentHash: yield* vectorEmbedContentHash({
					text: input.text,
					metadata: input.metadata,
				}),
			},
		],
	})
})
