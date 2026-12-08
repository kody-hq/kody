import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	embedTextForVectorize,
	isCapabilitySearchOffline,
} from '#worker/vectorize/embedding.ts'
import {
	recordVectorEmbedFingerprint,
	shouldSkipVectorEmbed,
	tryDeleteVectorEmbedFingerprint,
} from '#worker/vectorize/embed-fingerprints.ts'
import {
	deleteVectorsByIds,
	hasVectorIndex,
	upsertVectors,
} from '#worker/vectorize/vector-index-resolver.ts'
import { userVectorNamespace } from '#worker/vectorize/vector-namespaces.ts'
import { buildLengthSafeVectorId } from '#worker/vectorize/vector-ids.ts'

export function jobVectorId(jobId: string): string {
	return buildLengthSafeVectorId({ prefix: 'job', rawId: jobId })
}

export async function upsertJobVector(
	env: Env,
	input: {
		jobId: string
		userId: OwnerId
		embedText: string
	},
): Promise<void> {
	if (!hasVectorIndex(env) || isCapabilitySearchOffline(env)) return
	const vectorId = jobVectorId(input.jobId)
	const namespace = userVectorNamespace(input.userId)
	const metadata = { kind: 'job', userId: input.userId }
	if (
		await shouldSkipVectorEmbed({
			env,
			userId: namespace,
			vectorId,
			text: input.embedText,
			metadata,
		})
	) {
		return
	}
	const values = await embedTextForVectorize(env, input.embedText)
	await upsertVectors(env, [
		{
			id: vectorId,
			values,
			namespace,
			metadata,
		},
	])
	await recordVectorEmbedFingerprint({
		env,
		userId: namespace,
		vectorId,
		text: input.embedText,
		metadata,
	})
}

export async function deleteJobVector(
	env: Env,
	jobId: string,
	ownerId: OwnerId,
): Promise<void> {
	const vectorId = jobVectorId(jobId)
	await tryDeleteVectorEmbedFingerprint({ env, vectorId })
	if (!hasVectorIndex(env) || isCapabilitySearchOffline(env)) return
	await deleteVectorsByIds(env, {
		ids: [vectorId],
		namespace: userVectorNamespace(ownerId),
	})
}
