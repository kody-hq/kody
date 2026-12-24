import type { PackageRepoActions } from './package-repo-actions.ts'

export type PackageRepoShell = {
	username: string
	kodyId: string
	name: string
	description: string
	isPrivate: boolean
	isListed: boolean
	listingId: string | null
	defaultBranch: string | null
	publishedCommit: string | null
	repoActions: PackageRepoActions
	iconUrl: string | null
	ownerProfilePublic: boolean
	viewerIsOwner: boolean
	viewerCanManage: boolean
	viewerCanManageAccess: boolean
	viewerCanSeeConnectedPeople: boolean
	openMergeRequestCount?: number
	/** False for plain repos that share package chrome. Defaults to true. */
	hasPackage?: boolean
}
