import { chunkArray } from '@kody-internal/shared/chunk.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import {
	loadPackageManifestForSource,
	loadPackageSourceRowsForUser,
} from '#worker/package-registry/source.ts'
import type {
	AuthoredPackageJson,
	SavedPackageRecord,
} from '#worker/package-registry/types.ts'
import { toUnheldSourceView } from '#worker/repo/serving-commit.ts'

const savedPackageManifestDiscoveryConcurrency = 5

export type LoadedManifestForSavedPackage = {
	savedPackage: SavedPackageRecord
	manifest: AuthoredPackageJson
}

export const mapSettledInChunks = Effect.fn(
	'package-invocations.saved-package-manifest-discovery.mapSettledInChunks',
)(function* <T, TResult>(
	items: ReadonlyArray<T>,
	mapper: (item: T) => Effect.Effect<TResult, unknown>,
) {
	const results: Array<PromiseSettledResult<TResult>> = []
	for (const itemChunk of chunkArray(
		items,
		savedPackageManifestDiscoveryConcurrency,
	)) {
		const chunkResults = yield* Effect.forEach(
			itemChunk,
			(item) =>
				mapper(item).pipe(
					Effect.map((value): PromiseSettledResult<TResult> => ({
						status: 'fulfilled',
						value,
					})),
					Effect.catch((reason) =>
						Effect.succeed<PromiseSettledResult<TResult>>({
							status: 'rejected',
							reason,
						}),
					),
				),
			{ concurrency: 'unbounded' },
		)
		results.push(...chunkResults)
	}
	return results
})

/**
 * Prefetch every saved package source row in one `IN (…)` (KODY-BC), then
 * load manifests with the existing chunk concurrency of 5. A missing or
 * foreign-owned source becomes a per-package rejection with the same
 * "was not found" message as `loadPackageSourceRowForUser`. A prefetch
 * query failure rejects every package so callers collect discovery errors
 * and skip the KV topic map fill.
 *
 * Shared by wake discovery (`loadMatchingPackageSubscriptions`) and the
 * publish/refresh topic-map scan so both paths issue one `entity_sources`
 * query instead of ceil(N/5) sequential `IN`s.
 */
export const loadManifestsForSavedPackages = Effect.fn(
	'package-invocations.saved-package-manifest-discovery.loadManifestsForSavedPackages',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	userId: string
	savedPackages: ReadonlyArray<SavedPackageRecord>
}): Effect.fn.Return<
	Array<PromiseSettledResult<LoadedManifestForSavedPackage>>,
	never
> {
	if (input.savedPackages.length === 0) return []

	const sourcesAttempt = yield* legacy(
		'package-registry.loadPackageSourceRowsForUser',
		() =>
			loadPackageSourceRowsForUser({
				env: input.env,
				userId: input.userId,
				sourceIds: input.savedPackages.map(
					(savedPackage) => savedPackage.sourceId,
				),
			}),
	).pipe(
		Effect.map((value) => ({ ok: true as const, value })),
		Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
	)
	if (!sourcesAttempt.ok) {
		return input.savedPackages.map(() => ({
			status: 'rejected',
			reason: sourcesAttempt.error,
		}))
	}
	const sourcesById = sourcesAttempt.value

	return yield* mapSettledInChunks(input.savedPackages, (savedPackage) =>
		Effect.gen(function* () {
			const source = sourcesById.get(savedPackage.sourceId)
			if (!source) {
				return yield* Effect.fail(
					new Error(
						`Saved package source "${savedPackage.sourceId}" was not found.`,
					),
				)
			}
			const loaded = yield* legacy(
				'package-registry.loadPackageManifestForSource',
				() =>
					loadPackageManifestForSource({
						env: input.env as Env,
						userId: input.userId,
						source: toUnheldSourceView(source),
					}),
			)
			return {
				savedPackage,
				manifest: loaded.manifest,
			} satisfies LoadedManifestForSavedPackage
		}),
	)
})
