import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadWritableAccountSavedPackage } from '#app/account-package-write-access.ts'
import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { updateSavedPackage } from '#worker/package-registry/repo.ts'
import {
	packageMutationResult,
	type PackageMutationResult,
} from './package-mutation-result.ts'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

export async function setAccountPackageRedirectToApp(input: {
	env: Env
	request: Request
	user: AuthenticatedUser
	packageId: string
	redirectPageToApp: boolean
}): Promise<PackageMutationResult> {
	const resolved = await loadWritableAccountSavedPackage({
		env: input.env,
		user: input.user,
		packageId: input.packageId.trim(),
		permission: 'package:write',
	})
	if (!resolved.ok) {
		return packageMutationResult(
			{ ok: false, error: 'Package not found.' },
			404,
		)
	}
	const { savedPackage, ownerUserId } = resolved.package
	if (input.redirectPageToApp && !savedPackage.hasApp) {
		return packageMutationResult(
			{
				ok: false,
				error: 'Only a package with an app can send visitors to it.',
			},
			400,
		)
	}
	const changed = await updateSavedPackage(input.env.APP_DB, {
		userId: ownerUserId,
		packageId: savedPackage.id,
		redirectPageToApp: input.redirectPageToApp,
		audit: optionalOrgAuditWriter(input.env, input.user.request),
	})
	return changed
		? packageMutationResult({ ok: true, packageId: savedPackage.id })
		: packageMutationResult({ ok: false, error: 'Package not found.' }, 404)
}
