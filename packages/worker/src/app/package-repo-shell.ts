import { resolvePackageListIconUrl } from '#universal/identity-icon-urls.ts'
import type { PackageRepoShell } from '#universal/package-repo-shell.ts'
import { packagePageIsPrivate, type PackagePageAccess } from './package-page.ts'

type RepoShellOwner = Pick<
	NonNullable<Extract<PackagePageAccess, { kind: 'page' }>['ownerPackage']>,
	| 'name'
	| 'description'
	| 'isPrivate'
	| 'hasCommunityListing'
	| 'publishedCommit'
>

export function buildPackageRepoShell(
	page: Extract<PackagePageAccess<RepoShellOwner>, { kind: 'page' }> & {
		ownerPackage: RepoShellOwner
	},
): PackageRepoShell {
	const { username, kodyId, ownerPackage } = page
	const listing = page.listing?.listing
	return {
		username,
		kodyId,
		name: ownerPackage.name,
		description: listing?.description ?? ownerPackage.description ?? '',
		isPrivate: packagePageIsPrivate(page),
		isListed: ownerPackage.hasCommunityListing,
		listingId: listing?.id ?? null,
		defaultBranch: listing?.defaultBranch ?? null,
		publishedCommit: ownerPackage.publishedCommit ?? null,
		iconUrl:
			listing?.iconUrl ??
			resolvePackageListIconUrl({
				username,
				kodyId,
				listingId: null,
				listingIconCommit: null,
				publishedCommit: ownerPackage.publishedCommit ?? null,
			}),
		ownerProfilePublic: page.ownerProfilePublic,
		viewerIsOwner: page.viewerIsOwner,
		viewerCanManage: page.viewerCanManage,
		viewerCanManageAccess: page.viewerCanManageAccess,
		viewerCanSeeConnectedPeople: page.viewerCanSeeConnectedPeople,
		openMergeRequestCount: page.openMergeRequestCount,
	}
}
