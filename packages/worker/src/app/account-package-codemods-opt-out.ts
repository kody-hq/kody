import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadWritableAccountSavedPackage } from '#app/account-package-write-access.ts'
import { setSavedPackageCodemodsOptedOutAt } from '#worker/package-registry/repo.ts'
import {
	packageMutationResult,
	type PackageMutationResult,
} from './package-mutation-result.ts'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

export async function setAccountPackageCodemodsOptOut(input: {
	env: Env
	request: Request
	user: AuthenticatedUser
	packageId: string
	optedOut: boolean
}): Promise<PackageMutationResult> {
	const resolved = await loadWritableAccountSavedPackage({
		env: input.env,
		user: input.user,
		packageId: input.packageId.trim(),
		permission: 'package:publish',
	})
	if (!resolved.ok) {
		return packageMutationResult(
			{ ok: false, error: 'Package not found.' },
			404,
		)
	}
	const changed = await setSavedPackageCodemodsOptedOutAt(input.env.APP_DB, {
		userId: resolved.package.ownerUserId,
		packageId: resolved.package.savedPackage.id,
		optedOutAt: input.optedOut ? new Date().toISOString() : null,
	})
	return changed
		? packageMutationResult({
				ok: true,
				packageId: resolved.package.savedPackage.id,
			})
		: packageMutationResult({ ok: false, error: 'Package not found.' }, 404)
}
