import { parsePackageAppMountSegment } from '@kody-internal/shared/public-urls.ts'
import { workspaceWorkName } from '#universal/identity-icon-leaf.ts'
import {
	workspaceAppEntries,
	workspaceAppKey,
} from '#universal/workspace-apps.ts'
import { runnablePackageAppHref } from '#app/package-repo-actions.ts'
import { listSavedPackageNamedAppIds } from '#worker/package-registry/repo.ts'
import { isOwnerRole } from '#worker/orgs/admin-role-rules.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import { toPublicProfilePackageItem } from '#app/community-public.ts'
import {
	canReadPrivatePlainRepos,
	canSeeResource,
	checkPermission,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import {
	listProfileRepositories,
	listPublicProfilePackages,
	readProfilePackageSignifierCounts,
} from '#worker/community/profile-service.ts'
import { listPublicProfilePackages as listPublicProfilePackageRows } from '#worker/community/profile-repo.ts'
import { buildOrgAvatarUrl } from '#worker/orgs/org-avatar.ts'
import type { OrgBinding } from '#worker/orgs/repo.ts'
import { listOrgOpenPackageMergeRequests } from '#worker/package-capabilities/merge-requests-repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import type { ProfileLoaderData } from '#universal/loader-data.ts'

type OrgInventoryScope = {
	env: Env
	user: { mcpUser: McpUserContext }
	binding: OrgBinding
}

type OrgInventoryPackage = Awaited<
	ReturnType<typeof listPublicProfilePackages>
>[number]

function loadOrgInventoryAccess(input: OrgInventoryScope) {
	return computeEffectivePermissions({
		env: input.env,
		request: deriveRequestContext({
			user: input.user.mcpUser,
			source: { kind: 'session' },
			orgBinding: input.binding,
		}),
	})
}

function orgPackageItem(
	pkg: OrgInventoryPackage,
	access: Awaited<ReturnType<typeof loadOrgInventoryAccess>>,
	orgId: string,
	slug: string,
) {
	const resource = packageResource({
		id: pkg.packageId,
		userId: orgId,
		label: pkg.name,
	})
	// A public listing can resolve without permission to read the saved package.
	const canOpenDetail =
		checkPermission(access, 'package:read', resource).allowed ||
		Boolean(pkg.communityListingId)
	const item = toPublicProfilePackageItem(pkg, {
		includeOwnerVisibility: true,
		username: slug,
		canOpenDetail,
	})
	return !canOpenDetail && (pkg.isPrivate || pkg.hidden)
		? { ...item, iconUrl: null }
		: item
}

/** Unscoped reads load the Library. Shortcuts can name one app of a package. */
export async function loadWorkspaceWork(
	input: OrgInventoryScope & {
		packageSlugs?: Array<string>
	},
) {
	const orgId = input.binding.org.id
	const slug = input.binding.org.slug ?? ''
	const requested = input.packageSlugs && new Set(input.packageSlugs)
	const mounts = input.packageSlugs?.map(parsePackageAppMountSegment)
	const [access, packages] = await Promise.all([
		loadOrgInventoryAccess(input),
		listPublicProfilePackages({
			env: input.env,
			ownerStableUserId: orgId,
			includePrivate: true,
			packageSlugs: mounts?.flatMap((mount) => (mount ? [mount.kodyId] : [])),
			includeSignifierCounts: !input.packageSlugs,
		}),
	])
	const named =
		(!mounts || mounts.some((mount) => mount?.appId)) &&
		packages.some((pkg) => pkg.hasApp)
			? await listSavedPackageNamedAppIds(
					input.env.APP_DB,
					orgId,
					mounts ? packages.map((pkg) => pkg.packageId) : undefined,
				)
			: null
	return packages.flatMap((pkg) => {
		const resource = packageResource({
			id: pkg.packageId,
			userId: orgId,
			label: pkg.name,
		})
		const canRun = canRunApp(access, orgId, pkg)
		if (!canRun && !canSeeResource(access, resource)) return []
		const item = orgPackageItem(pkg, access, orgId, slug)
		const readable = checkPermission(access, 'package:read', resource).allowed
		if (!canRun && !readable && item.canOpenDetail === false) return []
		return workspaceAppEntries(
			{ name: workspaceWorkName(item.name), kodyId: item.kodyId },
			canRun ? named?.get(pkg.packageId) : undefined,
		)
			.filter((app) => !requested || requested.has(workspaceAppKey(app)))
			.map((app) => ({
				...app,
				iconUrl: item.iconUrl,
				description: readable ? item.description : '',
				tags: readable ? item.tags : [],
				jobCount: readable ? item.jobCount : 0,
				webhookCount: readable ? item.webhookCount : 0,
				updatedAt: item.updatedAt,
				appHref: canRun
					? runnablePackageAppHref({
							env: input.env,
							username: slug,
							kodyId: item.kodyId,
							appId: app.appId,
						})
					: null,
				readable,
				canOpenDetail: item.canOpenDetail !== false,
				canShare:
					readable &&
					checkPermission(access, 'package:manage_access', resource).allowed,
			}))
	})
}

export async function loadOrgRepositoryCounts(
	input: OrgInventoryScope & { packageSlugs: Array<string> },
) {
	const orgId = input.binding.org.id
	const [access, packages] = await Promise.all([
		loadOrgInventoryAccess(input),
		listPublicProfilePackageRows(input.env.APP_DB, {
			ownerStableUserId: orgId,
			packageSlugs: input.packageSlugs,
			includePrivate: true,
		}),
	])
	const visible = packages.filter((pkg) =>
		canSeeResource(
			access,
			packageResource({ id: pkg.packageId, userId: orgId, label: pkg.name }),
		),
	)
	const counts = await readProfilePackageSignifierCounts({
		env: input.env,
		ownerStableUserId: orgId,
		packages: visible,
	})
	return visible.map(({ packageId, kodyId }) => ({
		kodyId,
		...counts.get(packageId)!,
	}))
}

/** Permission checks for both the app launcher and the workspace library. */
function canRunApp(
	access: Awaited<ReturnType<typeof loadOrgInventoryAccess>>,
	orgId: OrgBinding['org']['id'],
	pkg: OrgInventoryPackage,
) {
	return (
		pkg.hasApp &&
		checkPermission(access, 'app:execute', {
			type: 'app',
			id: pkg.packageId,
			orgId,
		}).allowed
	)
}

export async function loadOrgAppListData(input: OrgInventoryScope) {
	const orgId = input.binding.org.id
	const username = input.binding.org.slug ?? ''
	const [access, packages] = await Promise.all([
		loadOrgInventoryAccess(input),
		listPublicProfilePackages({
			env: input.env,
			ownerStableUserId: orgId,
			includePrivate: true,
			includeSignifierCounts: false,
		}),
	])
	const executableApps = new Set<string>()
	const packageIds = new Map<string, string>()
	const apps = []
	const seen = new Set<string>()
	for (const pkg of packages) {
		const leaf = pkg.kodyId.toLowerCase()
		if (seen.has(leaf)) continue
		seen.add(leaf)
		if (!pkg.hasApp) continue
		const mayRun = canRunApp(access, orgId, pkg)
		if (
			!mayRun &&
			!canSeeResource(
				access,
				packageResource({ id: pkg.packageId, userId: orgId, label: pkg.name }),
			)
		)
			continue
		if (mayRun) executableApps.add(pkg.kodyId)
		packageIds.set(pkg.kodyId, pkg.packageId)
		const item = orgPackageItem(pkg, access, orgId, username)
		apps.push({ ...item, name: workspaceWorkName(item.name) })
	}
	apps.sort(
		(left, right) =>
			right.updatedAt.localeCompare(left.updatedAt) ||
			left.kodyId.localeCompare(right.kodyId),
	)
	const namedByPackageId =
		apps.length > 0
			? await listSavedPackageNamedAppIds(input.env.APP_DB, orgId)
			: new Map<string, Array<string>>()
	/** Named apps per listed kodyId; a package with only `default` is absent. */
	const namedAppIds = new Map<string, Array<string>>()
	for (const [kodyId, packageId] of packageIds) {
		const named = namedByPackageId.get(packageId)
		if (named?.length) namedAppIds.set(kodyId, named)
	}
	return { username, apps, executableApps, namedAppIds }
}

/**
 * Repositories owned by an org, personal or team (`saved_packages` and `user_repos` with
 * `user_id = org.id`), for `/@slug/-/repositories`. Packages pass `canSeeResource`
 * (owners see everything; members see grants). Plain repos have no grant
 * surface: public ones show to every member, private ones only with org-wide
 * `package:read` (same inventory as MCP `repoList` for the bound org).
 */
export async function loadOrgRepositoriesData(
	input: OrgInventoryScope & {
		query: string
		unordered?: boolean
		limit?: number
		includeSignifierCounts?: boolean
		includeOpenMergeRequests?: boolean
	},
): Promise<
	Omit<ProfileLoaderData, 'packages'> & {
		packages: Array<
			ProfileLoaderData['packages'][number] & { appHref?: string }
		>
		openMergeRequests?: Array<{
			id: string
			title: string
			kodyId: string
			packageName: string
		}>
	}
> {
	const orgId = input.binding.org.id
	const slug = input.binding.org.slug ?? ''
	const query = input.query.trim()
	const limit = input.limit
	const [org, access, repositories, openMergeRequests] = await Promise.all([
		input.env.APP_DB.prepare(
			`SELECT display_name, avatar_key, created_at FROM orgs WHERE id = ? AND deleted_at IS NULL`,
		)
			.bind(orgId)
			.first<{
				display_name: string | null
				avatar_key: string | null
				created_at: string
			}>(),
		loadOrgInventoryAccess(input),
		// Owners see every package, so the merged list can take their cap.
		// Anyone else reads uncapped: the cap applies after the visibility
		// filter, or packages the viewer cannot see could hide ones they can.
		listProfileRepositories({
			env: input.env,
			ownerStableUserId: orgId,
			ownerUsername: slug,
			unordered: input.unordered,
			...(limit != null && query ? { query } : {}),
			...(limit != null && isOwnerRole(input.binding.role) ? { limit } : {}),
			includePrivate: true,
			includeSignifierCounts: input.includeSignifierCounts,
		}),
		input.includeOpenMergeRequests
			? listOrgOpenPackageMergeRequests(input.env.APP_DB, orgId)
			: undefined,
	])
	const canReadPlainRepos = canReadPrivatePlainRepos(access)
	const allVisible = repositories.filter((pkg) =>
		pkg.hasPackage
			? canSeeResource(
					access,
					packageResource({
						id: pkg.packageId,
						userId: orgId,
						label: pkg.name,
					}),
				)
			: !pkg.isPrivate || canReadPlainRepos,
	)
	const visible = limit == null ? allVisible : allVisible.slice(0, limit)
	return {
		ok: true,
		profile: {
			username: slug,
			displayName: org?.display_name?.trim() || `@${slug}`,
			bio: null,
			avatarUrl: buildOrgAvatarUrl({
				slug,
				avatarKey: org?.avatar_key ?? null,
			}),
			visibility: 'public',
			joinedAt: org?.created_at ?? '',
			publicPackageCount: visible.filter((pkg) => !pkg.isPrivate).length,
			listingCount: visible.filter((pkg) => pkg.communityListingId).length,
		},
		packages: visible.map((pkg) => {
			if (!pkg.hasPackage) {
				return toPublicProfilePackageItem(pkg, {
					includeOwnerVisibility: true,
					username: slug,
				})
			}
			const item = orgPackageItem(pkg, access, orgId, slug)
			if (!canRunApp(access, orgId, pkg)) return item
			return {
				...item,
				appHref: runnablePackageAppHref({
					env: input.env,
					username: slug,
					kodyId: item.kodyId,
				}),
			}
		}),
		...(openMergeRequests && {
			openMergeRequests: openMergeRequests
				.filter(
					({ packageId, packageName }) =>
						checkPermission(
							access,
							'package:read',
							packageResource({
								id: packageId,
								userId: orgId,
								label: packageName,
							}),
						).allowed,
				)
				.map(({ id, title, kodyId, packageName }) => ({
					id,
					title,
					kodyId,
					packageName,
				})),
		}),
		activity: null,
		query: query || null,
		isSelf: true,
		loggedIn: true,
	}
}
