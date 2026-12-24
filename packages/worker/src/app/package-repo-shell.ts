import { resolvePackageListIconUrl } from '#universal/identity-icon-urls.ts'
import type { PackageRepoShell } from '#universal/package-repo-shell.ts'
import { packagePageIsPrivate, type PackagePageAccess } from './package-page.ts'
import { buildPackageRepoActionsForPage } from './package-repo-actions.ts'

type RepoShellOwner = NonNullable<
	Parameters<typeof buildPackageRepoActionsForPage>[0]['ownerPackage']
> & { name: string; description: string; isPrivate: boolean }

export async function buildPackageRepoShell(
	page: Extract<PackagePageAccess<RepoShellOwner>, { kind: 'page' }>,
	env: Env,
	request: Request,
): Promise<PackageRepoShell> {
	const { username, kodyId, ownerPackage } = page
	const listing = page.listing?.listing
	return {
		username,
		kodyId,
		name: listing?.name ?? ownerPackage?.name ?? `@${username}/${kodyId}`,
		description: listing?.description ?? ownerPackage?.description ?? '',
		isPrivate: packagePageIsPrivate(page),
		isListed: Boolean(listing),
		listingId: listing?.id ?? null,
		defaultBranch: listing?.defaultBranch ?? null,
		publishedCommit: ownerPackage?.publishedCommit ?? null,
		repoActions: await buildPackageRepoActionsForPage(page, env, request),
		iconUrl:
			listing?.iconUrl ??
			resolvePackageListIconUrl({
				username,
				kodyId,
				listingId: null,
				listingIconCommit: null,
				publishedCommit: ownerPackage?.publishedCommit ?? null,
			}),
		ownerProfilePublic: page.ownerProfilePublic,
		viewerIsOwner: page.viewerIsOwner,
		viewerCanManage: page.viewerCanManage,
		viewerCanManageAccess: page.viewerCanManageAccess,
		viewerCanSeeConnectedPeople: page.viewerCanSeeConnectedPeople,
		openMergeRequestCount: page.openMergeRequestCount,
		hasPackage: page.hasPackage,
	}
}
