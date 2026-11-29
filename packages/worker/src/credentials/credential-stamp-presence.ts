/**
 * Whether a package's current publish stored a credential stamp (issue #3836
 * phase 3). Presence is the per-package switch for fail-closed credential
 * checks. No stamp, a missing KV binding, or a missing publish keeps the
 * legacy credential path. A stored blob that is not a valid stamp fail-closes.
 * Remove when: issue #3836 phase 3 enforces credential stamps on every package.
 */
import * as Effect from 'effect/Effect'
import { memoizeCredentialEffect } from './credential-effect-cache.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { getSavedPackageByIdInAnyOrg } from '#worker/package-registry/repo.ts'
import {
	hasPublishedRuntimeArtifacts,
	readPublishedCredentialStamp,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { toUnheldSourceView } from '#worker/repo/serving-commit.ts'
/**
 * Missing stamp stays on the legacy path. Any stored blob, including one
 * `isStoredCredentialStamp` rejects, fail-closes so a malformed publish cannot
 * restore undeclared credential access.
 * Remove when: issue #3836 phase 3 enforces credential stamps on every package.
 */
export function storedCredentialStampEnforces(stored: unknown): boolean {
	return stored != null
}

const presenceByRequest = new WeakMap<
	RequestContext,
	Map<string, Effect.Effect<boolean, unknown>>
>()

const readPackageCarriesCredentialStamp = Effect.fn(
	'credential-stamp-presence.readPackageCarriesCredentialStamp',
)(function* (input: {
	env: Env
	orgId: string
	packageId: string
}): Effect.fn.Return<boolean, unknown> {
	if (!hasPublishedRuntimeArtifacts(input.env)) return false
	// The acting org is not the package owner for an imported dependency.
	// Stamp presence is a fact about the package, like its manifest.
	const saved = yield* legacy('getSavedPackageByIdInAnyOrg', () =>
		getSavedPackageByIdInAnyOrg(input.env.APP_DB, input.packageId),
	)
	if (!saved) return false
	const row = yield* legacy('getEntitySourceById', () =>
		getEntitySourceById(input.env.APP_DB, saved.sourceId),
	)
	// The stamp of the commit the app runs, not one held for approval.
	const source = row ? toUnheldSourceView(row) : null
	const publishedCommit = source?.published_commit
	if (!publishedCommit || source.user_id !== saved.userId) return false
	const stored = yield* legacy('readPublishedCredentialStamp', () =>
		readPublishedCredentialStamp({
			env: input.env,
			sourceId: saved.sourceId,
			publishedCommit,
		}),
	)
	return storedCredentialStampEnforces(stored)
})

/**
 * True when this package's published commit has a sealed credential stamp.
 * Cached for the request. Unstamped packages stay on the legacy path.
 * Permanent: stored data or clients from before this change still exist.
 */
export const packageCarriesCredentialStamp = Effect.fn(
	'credential-stamp-presence.packageCarriesCredentialStamp',
)(function* (input: {
	env: Env
	request: RequestContext | null
	orgId: string
	packageId: string
}): Effect.fn.Return<boolean, unknown> {
	const load = readPackageCarriesCredentialStamp(input)
	if (!input.request) return yield* load
	let byPackage = presenceByRequest.get(input.request)
	if (!byPackage) {
		byPackage = new Map()
		presenceByRequest.set(input.request, byPackage)
	}
	const cacheKey = `${input.orgId}\n${input.packageId}`
	return yield* memoizeCredentialEffect(byPackage, cacheKey, load)
})
