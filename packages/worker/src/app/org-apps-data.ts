import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import type { OrgBinding } from '#worker/orgs/repo.ts'
import { loadOrgRepositoriesData } from '#app/org-repositories-data.ts'
import { resolvePackageAppLinks } from '#app/package-repo-actions.ts'

type OrgAppsInput = {
	env: Env
	user: { mcpUser: McpUserContext }
	binding: OrgBinding
}

async function loadVisibleApps(input: OrgAppsInput) {
	const payload = await loadOrgRepositoriesData({
		env: input.env,
		user: input.user,
		binding: input.binding,
		query: '',
		includeAppGrants: true,
	})
	return {
		username: payload.profile.username,
		visibleApps: payload.packages.filter((pkg) => pkg.hasApp),
	}
}

function withAppHrefs(
	input: OrgAppsInput,
	username: string,
	apps: Awaited<ReturnType<typeof loadVisibleApps>>['visibleApps'],
) {
	return mapWithConcurrency(apps, 6, async (pkg) => {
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
	})
}

/**
 * Package apps the viewer can see in an org, most recently updated first,
 * each with the Open app href the viewer may follow (null when they cannot
 * run it). Backs `/@slug/-/apps`.
 */
export async function loadOrgAppsData(input: OrgAppsInput) {
	const { username, visibleApps } = await loadVisibleApps(input)
	return { username, apps: await withAppHrefs(input, username, visibleApps) }
}

/**
 * The first `limit` apps from {@link loadOrgAppsData} that the viewer may
 * open, resolving links a page at a time so apps the viewer cannot run never
 * take a slot. Backs the Overview Apps rail.
 */
export async function loadOrgOpenableAppsData(
	input: OrgAppsInput & { limit: number },
) {
	const { username, visibleApps } = await loadVisibleApps(input)
	const apps: Array<(typeof visibleApps)[number] & { appHref: string }> = []
	for (
		let offset = 0;
		offset < visibleApps.length && apps.length < input.limit;
		offset += input.limit
	) {
		const page = await withAppHrefs(
			input,
			username,
			visibleApps.slice(offset, offset + input.limit),
		)
		for (const app of page) {
			if (app.appHref && apps.length < input.limit) {
				apps.push({ ...app, appHref: app.appHref })
			}
		}
	}
	return { username, apps }
}
