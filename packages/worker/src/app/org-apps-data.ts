import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import type { OrgBinding } from '#worker/orgs/repo.ts'
import { loadOrgAppListData } from '#app/org-repositories-data.ts'
import { recordServerTiming } from '#worker/request-context.ts'
import { resolvePackageAppLinks } from '#app/package-repo-actions.ts'

type OrgAppsInput = {
	env: Env
	user: { mcpUser: McpUserContext }
	binding: OrgBinding
	request?: Request
}

function loadVisibleApps(input: OrgAppsInput) {
	return recordServerTiming(
		'apps-list',
		() => loadOrgAppListData(input),
		input.request,
	)
}

function withAppHrefs(
	input: OrgAppsInput,
	username: string,
	apps: Awaited<ReturnType<typeof loadVisibleApps>>['apps'],
	executableApps: ReadonlySet<string>,
) {
	return mapWithConcurrency(apps, 6, async (pkg) => {
		const links = await resolvePackageAppLinks({
			env: input.env,
			username,
			kodyId: pkg.kodyId,
			viewerMayRun: executableApps.has(pkg.kodyId),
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
	const {
		username,
		apps: visibleApps,
		executableApps,
	} = await loadVisibleApps(input)
	const apps = await recordServerTiming(
		'apps-links',
		() => withAppHrefs(input, username, visibleApps, executableApps),
		input.request,
	)
	return { username, apps }
}

/**
 * The first `limit` apps from {@link loadOrgAppsData} that the viewer may
 * open, resolving links a page at a time so apps the viewer cannot run never
 * take a slot. Backs the Overview Apps rail.
 */
export async function loadOrgOpenableAppsData(
	input: OrgAppsInput & { limit: number },
) {
	const {
		username,
		apps: visibleApps,
		executableApps,
	} = await loadVisibleApps(input)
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
			executableApps,
		)
		for (const app of page) {
			if (app.appHref && apps.length < input.limit) {
				apps.push({ ...app, appHref: app.appHref })
			}
		}
	}
	return { username, apps }
}
