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
import { savedPackageVectorId } from './repo.ts'

export async function upsertSavedPackageVector(
	env: Env,
	input: {
		packageId: string
		userId: OwnerId
		embedText: string
	},
) {
	if (!hasVectorIndex(env) || isCapabilitySearchOffline(env)) return
	const vectorId = savedPackageVectorId(input.packageId)
	const namespace = userVectorNamespace(input.userId)
	const metadata = {
		kind: 'package',
		userId: input.userId,
	}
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

export async function deleteSavedPackageVector(
	env: Env,
	packageId: string,
	ownerId: OwnerId,
) {
	const vectorId = savedPackageVectorId(packageId)
	await tryDeleteVectorEmbedFingerprint({ env, vectorId })
	if (!hasVectorIndex(env) || isCapabilitySearchOffline(env)) return
	await deleteVectorsByIds(env, {
		ids: [vectorId],
		namespace: userVectorNamespace(ownerId),
	})
}
