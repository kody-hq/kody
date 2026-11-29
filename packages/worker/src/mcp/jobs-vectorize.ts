import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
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

export function jobVectorId(jobId: string): string {
	return buildLengthSafeVectorId({ prefix: 'job', rawId: jobId })
}

export const upsertJobVector = Effect.fn('mcp.upsertJobVector')(function* (
	env: Env,
	input: {
		jobId: string
		userId: OwnerId
		embedText: string
	},
) {
	const index = getCapabilityVectorIndex(env)
	if (!index || isCapabilitySearchOffline(env)) return
	const vectorId = jobVectorId(input.jobId)
	const namespace = userVectorNamespace(input.userId)
	const metadata = { kind: 'job', userId: input.userId }
	if (
		yield* legacy('shouldSkipVectorEmbed', () =>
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
	const values = yield* legacy('embedTextForVectorize', () =>
		embedTextForVectorize(env, input.embedText),
	)
	yield* outbound(
		'mcp.jobVector.upsert',
		() =>
			index.upsert([
				{
					id: vectorId,
					values,
					namespace,
					metadata,
				},
			]),
		{ timeout: 'Infinity' },
	).pipe(Effect.mapError(outboundCause))
	yield* legacy('recordVectorEmbedFingerprint', () =>
		recordVectorEmbedFingerprint({
			env,
			userId: namespace,
			vectorId,
			text: input.embedText,
			metadata,
		}),
	)
})

export const deleteJobVector = Effect.fn('mcp.deleteJobVector')(function* (
	env: Env,
	jobId: string,
) {
	const vectorId = jobVectorId(jobId)
	yield* legacy('tryDeleteVectorEmbedFingerprint', () =>
		tryDeleteVectorEmbedFingerprint({ env, vectorId }),
	)
	const index = getCapabilityVectorIndex(env)
	if (!index || isCapabilitySearchOffline(env)) return
	yield* outbound('mcp.jobVector.delete', () => index.deleteByIds([vectorId]), {
		timeout: 'Infinity',
	}).pipe(Effect.mapError(outboundCause))
})
