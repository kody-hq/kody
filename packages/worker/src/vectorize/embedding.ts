import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { fnv1a32 } from '@kody-internal/shared/fnv1a.ts'
import * as Effect from 'effect/Effect'

/**
 * Workers AI embedding and Vectorize index access for every corpus that shares
 * the `CAPABILITY_VECTOR_INDEX` binding (builtin capabilities, saved packages,
 * memories, jobs). Lives outside `#mcp/*` because non-MCP subsystems — the
 * package registry, community search, job reindexing — embed and query the same
 * index, and used to reach into `#mcp/capabilities/capability-search.ts` to do
 * it.
 *
 * The `CAPABILITY_` name prefix refers to that shared binding, not to builtin
 * capabilities specifically.
 */

type VectorizeRuntimeEnv = {
	AI?: Ai
	AI_GATEWAY_ID?: string
	CAPABILITY_VECTOR_INDEX?: VectorizeIndex
	SENTRY_ENVIRONMENT?: string
	WRANGLER_IS_LOCAL_DEV?: string
}

type WorkersAiEmbeddingResponse = {
	data?: unknown
	shape?: unknown
}

export function getCapabilityVectorIndex(env: Env): VectorizeIndex | undefined {
	return (env as unknown as VectorizeRuntimeEnv).CAPABILITY_VECTOR_INDEX
}

/** Must match Vectorize index dimensions for production indexes. */
export const CAPABILITY_EMBEDDING_DIMENSIONS = 384
export const CAPABILITY_EMBEDDING_MODEL = '@cf/baai/bge-small-en-v1.5'
export const CAPABILITY_EMBEDDING_BATCH_SIZE = 8
export const CAPABILITY_EMBEDDING_MAX_INPUT_CHARS = 2_000

export function truncateEmbeddingInput(text: string) {
	if (text.length <= CAPABILITY_EMBEDDING_MAX_INPUT_CHARS) return text
	return text.slice(0, CAPABILITY_EMBEDDING_MAX_INPUT_CHARS)
}

/**
 * L2-normalized pseudo-embedding for offline / test search (no Workers AI call).
 */
export function deterministicEmbedding(
	text: string,
	dimensions: number = CAPABILITY_EMBEDDING_DIMENSIONS,
): number[] {
	const normalized = text.toLowerCase().trim()
	const vec = new Float64Array(dimensions)
	for (let i = 0; i < dimensions; i += 1) {
		const h = fnv1a32(`${normalized}:${i}`)
		vec[i] = h / 2 ** 32 - 0.5
	}
	let norm = 0
	for (let i = 0; i < dimensions; i += 1) norm += vec[i]! * vec[i]!
	norm = Math.sqrt(norm) || 1
	for (let i = 0; i < dimensions; i += 1) vec[i]! /= norm
	return [...vec]
}

export function isCapabilitySearchOffline(env: Env): boolean {
	const runtime = env as unknown as Record<string, string | undefined>
	if (runtime['SENTRY_ENVIRONMENT'] === 'test') return true
	if (runtime['WRANGLER_IS_LOCAL_DEV'] === 'true') return true
	if (
		!getCapabilityVectorIndex(env) &&
		runtime['SENTRY_ENVIRONMENT'] !== 'production'
	)
		return true
	return false
}

export const embedTextForVectorize = Effect.fn('vectorize.embedText')(
	function* (env: Env, text: string) {
		const rows = yield* embedTextsForVectorize(env, [text])
		return rows[0]!
	},
)

export type EmbedTextFn = (
	text: string,
) => Effect.Effect<Array<number>, unknown>

export function createTextEmbeddingCache(env: Env): {
	embedText: EmbedTextFn
} {
	const pending = new Map<string, ReturnType<EmbedTextFn>>()
	return {
		embedText: Effect.fn('vectorize.cachedEmbedding')(function* (text: string) {
			const cached = pending.get(text)
			if (cached != null) return yield* cached
			const shared = yield* Effect.cached(embedTextForVectorize(env, text))
			pending.set(text, shared)
			return yield* shared
		}),
	}
}

export const embedTextsForVectorize = Effect.fn('vectorize.embedTexts')(
	function* (env: Env, texts: ReadonlyArray<string>) {
		if (texts.length === 0) return []
		const truncatedTexts = texts.map((text) => truncateEmbeddingInput(text))

		const runtime = env as unknown as VectorizeRuntimeEnv
		if (!runtime.AI) {
			if (runtime.SENTRY_ENVIRONMENT !== 'production') {
				return truncatedTexts.map((text) => deterministicEmbedding(text))
			}
			return yield* Effect.fail(
				new Error(
					'AI binding is required for capability embeddings in production.',
				),
			)
		}
		const aiRuntime = runtime as VectorizeRuntimeEnv & { AI: Ai }

		const rows: Array<Array<number>> = []
		for (
			let offset = 0;
			offset < truncatedTexts.length;
			offset += CAPABILITY_EMBEDDING_BATCH_SIZE
		) {
			const batch = truncatedTexts.slice(
				offset,
				offset + CAPABILITY_EMBEDDING_BATCH_SIZE,
			)
			rows.push(...(yield* embedTextBatchForVectorize(aiRuntime, batch)))
		}
		return rows
	},
)

const workersAiEmbeddingTimeoutMs = 30_000

const runWorkersAiEmbeddingRequest = Effect.fn(
	'vectorize.runWorkersAiEmbeddingRequest',
)(function* (
	runtime: VectorizeRuntimeEnv & { AI: Ai },
	texts: ReadonlyArray<string>,
	options?: { gateway: { id: string } },
) {
	const response = (yield* outbound(
		'vectorize.workersAiEmbedding',
		() =>
			runtime.AI.run(
				CAPABILITY_EMBEDDING_MODEL,
				{
					text: [...texts],
					pooling: 'cls',
				},
				options,
			),
		{ timeout: workersAiEmbeddingTimeoutMs },
	).pipe(Effect.mapError(outboundCause))) as WorkersAiEmbeddingResponse
	return yield* Effect.try({
		try: () => parseWorkersAiEmbeddingResponse(response, texts.length),
		catch: toEffectError,
	})
})

const embedTextBatchForVectorize = Effect.fn('vectorize.embedTextBatch')(
	function* (
		runtime: VectorizeRuntimeEnv & { AI: Ai },
		texts: ReadonlyArray<string>,
	) {
		const gatewayId = runtime.AI_GATEWAY_ID?.trim()
		if (gatewayId) {
			return yield* runWorkersAiEmbeddingRequest(runtime, texts, {
				gateway: { id: gatewayId },
			}).pipe(
				Effect.catch((error) => {
					console.warn(
						JSON.stringify({
							message:
								'Workers AI Gateway embedding request failed; retrying direct Workers AI',
							gatewayId,
							error: getErrorMessage(error),
						}),
					)
					return runWorkersAiEmbeddingRequest(runtime, texts).pipe(
						Effect.mapError(
							(directError) =>
								new Error(
									`Workers AI embedding request failed after AI Gateway fallback. Gateway error: ${getErrorMessage(error)}. Direct error: ${getErrorMessage(directError)}`,
								),
						),
					)
				}),
			)
		}

		return yield* runWorkersAiEmbeddingRequest(runtime, texts)
	},
)

function parseWorkersAiEmbeddingResponse(
	response: WorkersAiEmbeddingResponse,
	expectedRows: number,
): Array<Array<number>> {
	if (!Array.isArray(response.data)) {
		throw new Error('Workers AI embedding response did not include data rows.')
	}
	if (response.data.length !== expectedRows) {
		throw new Error(
			`Workers AI embedding response row count mismatch: expected ${expectedRows}, received ${response.data.length}.`,
		)
	}
	if (Array.isArray(response.shape)) {
		const [rows, dimensions] = response.shape
		if (
			rows !== expectedRows ||
			dimensions !== CAPABILITY_EMBEDDING_DIMENSIONS
		) {
			throw new Error(
				`Workers AI embedding response shape mismatch: expected [${expectedRows}, ${CAPABILITY_EMBEDDING_DIMENSIONS}], received ${JSON.stringify(response.shape)}.`,
			)
		}
	}

	return response.data.map((row, rowIndex) => {
		if (!Array.isArray(row)) {
			throw new Error(`Workers AI embedding row ${rowIndex} is not an array.`)
		}
		if (row.length !== CAPABILITY_EMBEDDING_DIMENSIONS) {
			throw new Error(
				`Workers AI embedding row ${rowIndex} dimension mismatch: expected ${CAPABILITY_EMBEDDING_DIMENSIONS}, received ${row.length}.`,
			)
		}
		return row.map((value, columnIndex) => {
			if (typeof value !== 'number' || !Number.isFinite(value)) {
				throw new Error(
					`Workers AI embedding value at row ${rowIndex}, column ${columnIndex} is not a finite number.`,
				)
			}
			return value
		})
	})
}
