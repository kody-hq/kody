import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import type { OrgBinding } from '#worker/orgs/repo.ts'
import { loadOrgRepositoriesData } from '#app/org-repositories-data.ts'
import { resolvePackageAppLinks } from '#app/package-repo-actions.ts'

/**
 * Package apps the viewer can see in an org, most recently updated first,
 * each with the Open app href the viewer may follow (null when they cannot
 * run it). Shared by `/@slug/-/apps` and the Overview recent apps panel.
 */
export async function loadOrgAppsData(input: {
	env: Env
	user: { mcpUser: McpUserContext }
	binding: OrgBinding
	limit?: number
}) {
	const payload = await loadOrgRepositoriesData({
		env: input.env,
		user: input.user,
		binding: input.binding,
		query: '',
		includeAppGrants: true,
	})
	const username = payload.profile.username
	const visibleApps = payload.packages.filter((pkg) => pkg.hasApp)
	const apps = await mapWithConcurrency(
		input.limit == null ? visibleApps : visibleApps.slice(0, input.limit),
		6,
		async (pkg) => {
			const links = await resolvePackageAppLinks({
				env: input.env,
				username,
				kodyId: pkg.kodyId,
				viewer: input.user.mcpUser,
				ownerUserId: input.binding.org.id,
				hasPackage: true,
				hasApp: true,
			})
			return { ...pkg, appHref: links?.packageAppHref ?? null }
		},
	)
	return { username, apps }
}
