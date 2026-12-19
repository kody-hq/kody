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
	iconUrl: string | null
	ownerProfilePublic: boolean
	viewerIsOwner: boolean
	viewerCanManage: boolean
	viewerCanManageAccess: boolean
	viewerCanSeeConnectedPeople: boolean
	openMergeRequestCount?: number
}
