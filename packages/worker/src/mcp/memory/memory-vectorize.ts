import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	embedTextForVectorize,
	getCapabilityVectorIndex,
	isCapabilitySearchOffline,
} from '#worker/vectorize/embedding.ts'
import {
	recordVectorEmbedFingerprint,
	shouldSkipVectorEmbed,
	tryDeleteVectorEmbedFingerprint,
} from '#worker/vectorize/embed-fingerprints.ts'
import { userVectorNamespace } from '#worker/vectorize/vector-namespaces.ts'
import { buildLengthSafeVectorId } from '#worker/vectorize/vector-ids.ts'
import type { MemoryStatus } from './types.ts'

export function memoryVectorId(memoryId: string): string {
	return buildLengthSafeVectorId({ prefix: 'memory', rawId: memoryId })
}

export const upsertMemoryVector = Effect.fn(
	'memory-vectorize.upsertMemoryVector',
)(function* (
	env: Env,
	input: {
		memoryId: string
		userId: OwnerId
		category: string | null
		status: MemoryStatus
		embedText: string
	},
) {
	const index = getCapabilityVectorIndex(env)
	if (!index || isCapabilitySearchOffline(env)) return
	const vectorId = memoryVectorId(input.memoryId)
	const namespace = userVectorNamespace(input.userId)
	const metadata = {
		kind: 'memory',
		userId: input.userId,
		status: input.status,
		...(input.category ? { category: input.category } : {}),
	}
	if (
		yield* legacy('vectorize.shouldSkipVectorEmbed', () =>
			shouldSkipVectorEmbed({
				env,
				userId: namespace,
				vectorId,
				text: input.embedText,
				metadata,
			}),
		)
	) {
		return
	}
	const values = yield* legacy('vectorize.embedTextForVectorize', () =>
		embedTextForVectorize(env, input.embedText),
	)
	yield* outbound(
		'memory-vectorize.upsert',
		() =>
			index.upsert([
				{
					id: vectorId,
					values,
					namespace,
					metadata,
				},
			]),
		{ timeout: Duration.millis(outboundTimeoutMs.http) },
	)
	yield* legacy('vectorize.recordVectorEmbedFingerprint', () =>
		recordVectorEmbedFingerprint({
			env,
			userId: namespace,
			vectorId,
			text: input.embedText,
			metadata,
		}),
	)
})

export const deleteMemoryVector = Effect.fn(
	'memory-vectorize.deleteMemoryVector',
)(function* (env: Env, memoryId: string) {
	const vectorId = memoryVectorId(memoryId)
	yield* legacy('vectorize.tryDeleteVectorEmbedFingerprint', () =>
		tryDeleteVectorEmbedFingerprint({ env, vectorId }),
	)
	const index = getCapabilityVectorIndex(env)
	if (!index || isCapabilitySearchOffline(env)) return
	yield* outbound(
		'memory-vectorize.deleteByIds',
		() => index.deleteByIds([vectorId]),
		{ timeout: Duration.millis(outboundTimeoutMs.http) },
	)
})
