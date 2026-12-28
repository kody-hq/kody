import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import type { OrgBinding } from '#worker/orgs/repo.ts'
import { loadOrgAppListData } from '#app/org-repositories-data.ts'
import { recordServerTiming } from '#worker/request-context.ts'
import { resolvePackageAppLinks } from '#app/package-repo-actions.ts'
import { loadPackageAppLastOpened } from '#app/package-app-last-opened.ts'

type OrgAppsInput = {
	env: Env
	user: { mcpUser: McpUserContext }
	binding: OrgBinding
	request?: Request
}

/**
 * One entry per app: a package with named apps lists its `default` app and
 * then each named app right after it.
 */
function loadVisibleApps(input: OrgAppsInput) {
	return recordServerTiming(
		'apps-list',
		async () => {
			const data = await loadOrgAppListData(input)
			return {
				...data,
				apps: data.apps.flatMap((pkg) => [
					{ ...pkg, appId: null as string | null },
					...(data.namedAppIds.get(pkg.kodyId) ?? []).map((appId) => ({
						...pkg,
						appId,
						name: `${pkg.name} (${appId})`,
					})),
				]),
			}
		},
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
			appId: pkg.appId,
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
 * The first `limit` apps the viewer may open: the ones they opened most
 * recently first, then the rest most recently updated first. Links resolve a
 * page at a time so apps the viewer cannot run never take a slot. Backs the
 * Overview Apps rail.
 */
export async function loadOrgOpenableAppsData(
	input: OrgAppsInput & { limit: number },
) {
	const [{ username, apps: updatedOrder, executableApps }, lastOpened] =
		await Promise.all([
			loadVisibleApps(input),
			loadPackageAppLastOpened(input.env.APP_DB, {
				orgId: input.binding.org.id,
				personId: input.user.mcpUser.userId,
			}),
		])
	const visibleApps = updatedOrder.toSorted((left, right) => {
		const leftOpened = lastOpened.get(left.kodyId) ?? ''
		const rightOpened = lastOpened.get(right.kodyId) ?? ''
		if (leftOpened === rightOpened) return 0
		return leftOpened < rightOpened ? 1 : -1
	})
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
