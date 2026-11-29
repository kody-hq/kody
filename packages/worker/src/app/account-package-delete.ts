import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { loadWritableAccountSavedPackage } from '#app/account-package-write-access.ts'
import {
	packageMutationResult,
	type PackageMutationResult,
} from './package-mutation-result.ts'
import { CommunityActionError } from '#worker/community/errors.ts'
import {
	deleteSavedPackageProjection,
	PackageStorageCleanupError,
} from '#worker/package-registry/service.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'

type AuthenticatedUser = NonNullable<
	Effect.Success<ReturnType<typeof readAuthenticatedAppUser>>
>

export const deleteAccountPackage = Effect.fn(
	'account-package-delete.deleteAccountPackage',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	packageId: string
	confirmName: string
}): Effect.fn.Return<PackageMutationResult, unknown> {
	const packageId = input.packageId.trim()
	const confirmName = input.confirmName.trim()
	if (!packageId) {
		return packageMutationResult(
			{ ok: false, error: 'Package id is required.' },
			400,
		)
	}

	const resolved = yield* loadWritableAccountSavedPackage({
		env: input.env,
		user: input.user,
		packageId,
		permission: 'package:delete',
	})
	if (!resolved.ok)
		return packageMutationResult(
			{ ok: false, error: 'Package not found.' },
			404,
		)
	const { savedPackage, ownerUserId, actorUserId } = resolved.package
	if (confirmName !== savedPackage.name) {
		return packageMutationResult(
			{
				ok: false,
				error: `Type the package name "${savedPackage.name}" to delete it.`,
			},
			400,
		)
	}

	const attempt = yield* Effect.gen(function* () {
		yield* legacy('account-package-delete.deleteSavedPackageProjection', () =>
			deleteSavedPackageProjection({
				env: input.env,
				userId: ownerUserId,
				actorUserId,
				packageId,
				audit: optionalOrgAuditWriter(input.env, input.user.request),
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
				if (error instanceof PackageStorageCleanupError) {
					return {
						kind: 'return',
						value: packageMutationResult(
							{ ok: false, error: error.message },
							409,
						),
					} as const
				}
				return yield* Effect.fail(error)
			}),
		),
	)
	if (attempt.kind === 'return') return attempt.value

	return packageMutationResult({
		ok: true,
		deleted: true,
		packageId,
	})
})
