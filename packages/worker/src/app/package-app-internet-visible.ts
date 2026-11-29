// effect-edge: Promise callbacks for request infrastructure
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { resolveSavedPackageForPackageAppSlug } from '#worker/package-invocations/module-artifacts.ts'
import { approvedCommitCache } from '#worker/package-capabilities/approved-commit-cache.ts'
import { getServedPackageCapabilityApproval } from '#worker/package-capabilities/capability-approvals-repo.ts'

type PackageAppSlugLookup = Awaited<
	ReturnType<typeof resolveSavedPackageForPackageAppSlug>
>

/**
 * The published commit anonymous visitors of an internet-visible app run
 * (ADR 0069), or null when the app is not internet-visible or its owner never
 * approved a capability set for it. That is the serving commit once it has an
 * approval (carried forward when it serves, see `advanceServingCommit`), else
 * the previous approved commit while a wider republish awaits the owner.
 */
export const resolveInternetVisibleApprovedCommit = Effect.fn(
	'package-app-internet-visible.resolveInternetVisibleApprovedCommit',
)(function* (input: {
	env: Env
	lookup: PackageAppSlugLookup
}): Effect.fn.Return<string | null, unknown> {
	const savedPackage = input.lookup?.savedPackage
	if (!savedPackage?.hasApp || !savedPackage.isInternetVisible) return null
	return yield* legacy('published-package-cache.getOrCreate', () =>
		approvedCommitCache.getOrCreate({
			cacheKey: savedPackage.id,
			create: () =>
				runEdge(
					Effect.gen(function* () {
						const approval = yield* legacy(
							'capability-approvals-repo.getServedPackageCapabilityApproval',
							() =>
								getServedPackageCapabilityApproval(input.env.APP_DB, {
									packageId: savedPackage.id,
									ownerUserId: savedPackage.userId,
									sourceId: savedPackage.sourceId,
								}),
						)
						return approval?.publishedCommit ?? null
					}),
				),
		}),
	)
})
