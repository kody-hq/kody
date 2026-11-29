import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Cause from 'effect/Cause'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { viewerIsSavedPackageOrgOwner } from '#app/package-viewer-access.ts'
import { CommunityActionError } from '#worker/community/errors.ts'
import { adoptCommunityFork } from '#worker/community/service.ts'
import {
	packageMutationResult,
	type PackageMutationResult,
} from './package-mutation-result.ts'
import { getSavedPackageByIdInAnyOrg } from '#worker/package-registry/repo.ts'

type AuthenticatedUser = NonNullable<
	Effect.Success<ReturnType<typeof readAuthenticatedAppUser>>
>

export const adoptAccountPackageFork = Effect.fn(
	'account-package-adopt.adoptAccountPackageFork',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedUser
	packageId: string
	reviewNote: string
}): Effect.fn.Return<PackageMutationResult, unknown> {
	const packageId = input.packageId.trim()
	if (!packageId) {
		return packageMutationResult(
			{ ok: false, error: 'Package id is required.' },
			400,
		)
	}
	const savedPackage = yield* legacy(
		'account-package-adopt.getSavedPackageByIdInAnyOrg',
		() => getSavedPackageByIdInAnyOrg(input.env.APP_DB, packageId),
	)
	if (
		!savedPackage ||
		!(yield* legacy('account-package-adopt.viewerIsSavedPackageOrgOwner', () =>
			viewerIsSavedPackageOrgOwner({
				env: input.env,
				viewer: input.user.mcpUser,
				ownerId: savedPackage.userId,
			}),
		))
	) {
		return packageMutationResult(
			{ ok: false, error: 'Package not found.' },
			404,
		)
	}
	const ownerUserId = savedPackage.userId
	const attempt = yield* Effect.gen(function* () {
		yield* legacy('account-package-adopt.adoptCommunityFork', () =>
			adoptCommunityFork({
				env: input.env,
				userId: ownerUserId,
				packageId,
				reviewSummary: input.reviewNote.trim(),
			}),
		)

		return { kind: 'continue' } as const
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (error instanceof CommunityActionError) {
					return {
						kind: 'return',
						value: packageMutationResult(
							{ ok: false, error: error.message },
							400,
						),
					} as const
				}
				return yield* Effect.fail(error)
			}),
		),
	)
	if (attempt.kind === 'return') return attempt.value

	return packageMutationResult({ ok: true, packageId })
})
