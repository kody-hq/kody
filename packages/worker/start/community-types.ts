import type { PackageSecurityAuditView } from '#universal/package-security-audit-rubric.ts'
import type { PackageRepoActions } from '#universal/package-repo-actions.ts'
import type { HighlightedCode } from '#universal/highlighted-code.ts'
import type {
	PublicCommunityListing,
	ViewerListingInstall,
} from '#universal/community-public-types.ts'
import type { AccountPackageDetail } from '#universal/loader-data.ts'
export type CommunityDetailApiPayload = {
	ok: true
	repoActions?: PackageRepoActions | null
	listing: PublicCommunityListing | null
	ownerProfilePublic: boolean
	loggedIn: boolean
	viewerIsAdmin: boolean
	viewerIsOwner: boolean
	viewerCanManage: boolean
	/** The owner sends browser visitors of the package page to the app. */
	redirectsToApp?: boolean
	viewerCanManageAccess?: boolean
	/** Manage on a package with an app: shows the Connected people tab. */
	viewerCanSeeConnectedPeople?: boolean
	viewerCanPublish?: boolean
	viewerCanDelete?: boolean
	viewerCanAdoptCommunityFork?: boolean
	forkPrompt: string
	viewerInstall: ViewerListingInstall | null
	readmeContent: string | null
	readmeFences?: Array<HighlightedCode>
	hasAgentsDocs?: boolean
	imageBaseHref?: string | null
	ownerPackage: AccountPackageDetail | null
	hasPackage?: boolean
	packageShaped?: boolean
	username: string
	kodyId: string
	isPrivate: boolean
	invocationUrlOrigin: string
	/** Graded security audit, only for an internet-visible package. */
	securityAudit?: PackageSecurityAuditView | null
	pendingChanges?: {
		packageId: string
		openCount: number
		openRequests: Array<{
			id: string
			title: string
			branch: string
		}>
		branchesWithoutRequests: Array<{
			branch: string
			commit: string
		}>
	}
}

export type CommunityInstallApiPayload = {
	ok: boolean
	requiresAcknowledgement?: boolean
	status?: 'installed' | 'adaptation_required'
	packageId?: string
	targetName?: string
	agentPrompt?: string
	failedChecks?: Array<{ kind: string; message: string }>
	/**
	 * Lines of the fork that still name the origin package or scope after the
	 * fork rewrite. `agentPrompt` lists them too.
	 */
	leftoverOriginReferences?: Array<{
		file: string
		line: number
		snippet: string
	}>
	/** The account already had this fork; nothing new was created. */
	alreadyInstalled?: boolean
	message?: string | null
	error?: string
}

export type CommunityInstallOutcome = {
	status: 'installed' | 'adaptation_required'
	targetName: string
	agentPrompt: string
	packageId: string | null
	failedChecks: Array<{ kind: string; message: string }>
	alreadyInstalled: boolean
}
