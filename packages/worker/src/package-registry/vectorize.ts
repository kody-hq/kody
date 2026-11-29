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
import { savedPackageVectorId } from './repo.ts'

export const upsertSavedPackageVector = Effect.fn(
	'vectorize.upsertSavedPackageVector',
)(function* (
	env: Env,
	input: {
		packageId: string
		userId: OwnerId
		embedText: string
	},
) {
	const index = getCapabilityVectorIndex(env)
	if (!index || isCapabilitySearchOffline(env)) return
	const vectorId = savedPackageVectorId(input.packageId)
	const namespace = userVectorNamespace(input.userId)
	const metadata = {
		kind: 'package',
		userId: input.userId,
	}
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
		'vectorize.upsertSavedPackageVector.upsert',
		() =>
			index.upsert([
				{
					id: vectorId,
					values,
					namespace,
					metadata,
				},
			]),
		{ timeout: '30 seconds' },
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

export const deleteSavedPackageVector = Effect.fn(
	'vectorize.deleteSavedPackageVector',
)(function* (env: Env, packageId: string) {
	const vectorId = savedPackageVectorId(packageId)
	yield* legacy('tryDeleteVectorEmbedFingerprint', () =>
		tryDeleteVectorEmbedFingerprint({ env, vectorId }),
	)
	const index = getCapabilityVectorIndex(env)
	if (!index || isCapabilitySearchOffline(env)) return
	yield* outbound(
		'vectorize.deleteSavedPackageVector.deleteByIds',
		() => index.deleteByIds([vectorId]),
		{ timeout: '30 seconds' },
	).pipe(Effect.mapError(outboundCause))
})
