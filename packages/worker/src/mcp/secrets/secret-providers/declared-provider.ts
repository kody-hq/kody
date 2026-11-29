import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'

export const readDeclaredSecretProviderId = Effect.fn(
	'secret-providers.readDeclaredSecretProviderId',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: string
	savedPackage: SavedPackageRecord
}) {
	const loaded = yield* legacy('package-registry.loadManifestBySourceId', () =>
		loadPackageManifestBySourceId({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.userId,
			sourceId: input.savedPackage.sourceId,
		}),
	)
	const providerId = loaded.manifest.kody.secretProvider?.id?.trim()
	return providerId && providerId.length > 0 ? providerId : null
})
