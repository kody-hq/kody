import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	buildPackageRepoActions,
	buildPackageRepoActionsForPage,
	resolvePackageAppLinks,
} from '#app/package-repo-actions.ts'
import { loadCommunityDetailData } from '#app/community-data.ts'
import {
	loadPackagePage,
	ownerPackageForClient,
	packagePageIsPrivate,
} from '#app/package-page.ts'
import {
	loadOwnerPackageReadme,
	loadPackagePageHasAgentsDocs,
	resolvePackagePageReadmeImageBaseHref,
} from '#app/package-files-data.ts'
import { highlightMarkdownFences } from '#app/highlight-code.ts'
import type { HighlightedCode } from '#universal/highlighted-code.ts'
import type { PackageRepoActions } from '#universal/package-repo-actions.ts'
import { recordServerTiming } from '#worker/request-context.ts'
import { getCommunityListingById } from '#worker/community/repo.ts'
import { loadPublicPackageSecurityAudit } from '#worker/package-capabilities/security-audit-state.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	listPackageMergeRequestsForPackage,
	packageBranchList,
} from '#app/package-merge-requests.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { ServerTimingEntry } from '#worker/server-timing.ts'
export async function highlightReadmeFences(
	env: Env,
	readmeContent: string | null,
	serverTiming?: Array<ServerTimingEntry>,
): Promise<Array<HighlightedCode>> {
	if (!readmeContent) return []
	return highlightMarkdownFences(env, readmeContent, { serverTiming })
}

export async function readmeForPackagePage(
	input: {
		env: Env
		request: Request
		listingReadme: string | null | undefined
		ownerSourceId: string | null | undefined
		viewerIsOwner: boolean
		isPrivate: boolean
		ownerUserId?: string
	},
	serverTiming?: Array<ServerTimingEntry>,
) {
	let readmeContent = input.listingReadme ?? null
	let readmeCommit: string | null = null
	const ownerSourceId = input.ownerSourceId
	const ownerUserId = input.ownerUserId
	if (
		!readmeContent &&
		ownerSourceId &&
		ownerUserId &&
		(input.viewerIsOwner || !input.isPrivate)
	) {
		const loaded = await recordServerTiming(
			'owner-readme',
			() =>
				loadOwnerPackageReadme({
					env: input.env,
					request: input.request,
					userId: ownerUserId,
					sourceId: ownerSourceId,
				}),
			input.request,
		)
		readmeContent = loaded.content
		readmeCommit = loaded.commit
	}
	return {
		readmeContent,
		readmeCommit,
		readmeFences: await highlightReadmeFences(
			input.env,
			readmeContent,
			serverTiming,
		),
	}
}

/**
 * The graded audit a package shows publicly. Only an internet-visible
 * package has one; any other package (or a plain repo) returns null.
 */
export async function loadPublicSecurityAudit(
	env: Env,
	input: { ownerUserId: string; packageId: string | null | undefined },
) {
	if (!input.packageId) return null
	const savedPackage = await getSavedPackageById(env.APP_DB, {
		userId: input.ownerUserId,
		packageId: input.packageId,
	})
	return savedPackage
		? loadPublicPackageSecurityAudit(env.APP_DB, savedPackage)
		: null
}

export async function loadCommunityDetailPayload(
	env: Env,
	request: Request,
	listingId: string,
	detail = undefined as
		| Awaited<ReturnType<typeof loadCommunityDetailData>>
		| undefined,
) {
	detail ??= await loadCommunityDetailData(env, request, listingId)
	if (!detail?.listing) return { kind: 'not_found' as const }
	const serverTiming: Array<ServerTimingEntry> = []
	const [readmeFences, hasAgentsDocs, imageBaseHref, securityAudit] =
		await Promise.all([
			highlightReadmeFences(env, detail.listing.readmeContent, serverTiming),
			recordServerTiming(
				'agents-docs',
				() =>
					loadPackagePageHasAgentsDocs({
						env,
						request,
						listingId,
						ownerSourceId: detail.ownerPackage?.sourceId,
						viewerIsOwner: detail.viewerIsOwner,
					}),
				request,
			),
			resolvePackagePageReadmeImageBaseHref({
				listingId,
				ownerUsername: detail.username,
				kodyId: detail.listing.kodyId,
				usedListingReadme: true,
			}),
			getCommunityListingById(env.APP_DB, {
				listingId,
				includeDelisted: false,
			}).then((listing) =>
				listing
					? loadPublicSecurityAudit(env, {
							ownerUserId: listing.ownerUserId,
							packageId: listing.packageId,
						})
					: null,
			),
		])
	return {
		kind: 'page' as const,
		serverTiming,
		data: {
			...detail,
			repoActions: await withPackageAppLinks(
				env,
				request,
				buildPackageRepoActions({
					...detail,
					kodyId: detail.listing.kodyId,
				}),
				{
					username: detail.username,
					kodyId: detail.listing.kodyId,
					hasPackage: true,
					hasApp: detail.ownerPackage?.hasApp,
				},
			),
			hasPackage: true,
			packageShaped: false,
			readmeContent: detail.listing.readmeContent,
			kodyId: detail.listing.kodyId,
			isPrivate: false,
			readmeFences,
			hasAgentsDocs,
			imageBaseHref,
			securityAudit,
		},
	}
}
export async function loadCommunityPackagePayload(input: {
	env: Env
	request: Request
	username: string
	kodyId: string
	installOrg?: string | null
}) {
	const { env, request } = input
	const page = await loadPackagePage(input)
	if (page.kind !== 'page') return page
	const pendingChanges = await loadPackagePendingChanges({
		env,
		request,
		page,
	})
	const serverTiming: Array<ServerTimingEntry> = []
	const [readme, hasAgentsDocs, securityAudit] = await Promise.all([
		readmeForPackagePage(
			{
				env,
				request,
				listingReadme: page.listing?.listing?.readmeContent,
				ownerSourceId: page.ownerPackage?.sourceId,
				viewerIsOwner: page.viewerIsOwner,
				ownerUserId: page.ownerUserId,
				isPrivate: packagePageIsPrivate(page),
			},
			serverTiming,
		),
		recordServerTiming(
			'agents-docs',
			() =>
				loadPackagePageHasAgentsDocs({
					env,
					request,
					listingId: page.listing?.listing?.id,
					ownerSourceId: page.ownerPackage?.sourceId,
					viewerIsOwner: page.viewerIsOwner,
					ownerUserId: page.ownerUserId,
				}),
			request,
		),
		loadPublicSecurityAudit(env, {
			ownerUserId: page.ownerUserId,
			packageId:
				page.followTarget?.kind === 'package' ? page.followTarget.id : null,
		}),
	])
	const imageBaseHref = resolvePackagePageReadmeImageBaseHref({
		listingId: page.listing?.listing?.id,
		ownerUsername: page.username,
		kodyId: page.kodyId,
		usedListingReadme: Boolean(page.listing?.listing?.readmeContent),
		readmeCommit: readme.readmeCommit,
		publishedCommit: page.ownerPackage?.publishedCommit,
		pinnedCommit: page.listing?.listing?.pinnedCommit,
	})
	return {
		kind: 'page' as const,
		serverTiming,
		data: {
			ok: true as const,
			listing: page.listing?.listing ?? null,
			ownerProfilePublic: page.ownerProfilePublic,
			viewerIsOwner: page.viewerIsOwner,
			viewerCanManage: page.viewerCanManage,
			viewerCanManageAccess: page.viewerCanManageAccess,
			viewerCanSeeConnectedPeople: page.viewerCanSeeConnectedPeople,
			repoActions: await buildPackageRepoActionsForPage(page, env),
			viewerCanPublish: page.viewerCanPublish,
			viewerCanDelete: page.viewerCanDelete,
			viewerCanAdoptCommunityFork: page.viewerCanAdoptCommunityFork,
			loggedIn: page.loggedIn,
			viewerIsAdmin: page.listing?.viewerIsAdmin ?? false,
			forkPrompt: page.listing?.forkPrompt ?? '',
			viewerInstall: page.listing?.viewerInstall ?? null,
			readmeContent: readme.readmeContent,
			readmeFences: readme.readmeFences,
			hasAgentsDocs,
			imageBaseHref,
			ownerPackage: ownerPackageForClient(page),
			hasPackage: page.hasPackage,
			packageShaped: page.packageShaped === true,
			username: page.username,
			kodyId: page.kodyId,
			isPrivate: packagePageIsPrivate(page),
			invocationUrlOrigin: page.invocationUrlOrigin,
			securityAudit,
			...(pendingChanges ? { pendingChanges } : {}),
		},
	}
}

async function loadPackagePendingChanges(input: {
	env: Env
	request: Request
	page: Extract<Awaited<ReturnType<typeof loadPackagePage>>, { kind: 'page' }>
}) {
	const { page } = input
	if (!page.viewerCanManage || !page.ownerPackage?.id) return null
	const viewer = await readAuthenticatedAppUser(input.request, input.env)
	if (!viewer) return null
	try {
		const [requests, branches] = await Promise.all([
			listPackageMergeRequestsForPackage({
				env: input.env,
				ownerUserId: page.ownerUserId,
				packageId: page.ownerPackage.id,
				actorUserId: viewer.mcpUser.userId,
				status: 'open',
			}),
			packageBranchList({
				env: input.env,
				ownerUserId: page.ownerUserId,
				packageId: page.ownerPackage.id,
				actorUserId: viewer.mcpUser.userId,
			}),
		])
		const requestedBranches = new Set(requests.map((request) => request.branch))
		return {
			packageId: page.ownerPackage.id,
			openCount: requests.length,
			openRequests: requests.slice(0, 3).map((request) => ({
				id: request.id,
				title: request.title,
				branch: request.branch,
			})),
			branchesWithoutRequests: branches
				.filter(
					(branch) =>
						!branch.default &&
						!requestedBranches.has(branch.branch) &&
						!branch.branch.startsWith('kody/') &&
						!branch.branch.startsWith('sessions/') &&
						branch.branch !== 'kody-published' &&
						branch.branch !== 'kody-source-repair',
				)
				.map((branch) => ({
					branch: branch.branch,
					commit: branch.commit,
				})),
		}
	} catch (error) {
		reportHandledError('load-package-pending-changes', error)
		return null
	}
}

async function withPackageAppLinks(
	env: Env,
	request: Request,
	actions: PackageRepoActions,
	input: {
		username: string
		kodyId: string
		hasPackage: boolean
		hasApp?: boolean
	},
) {
	const viewer = (await readAuthenticatedAppUser(request, env))?.mcpUser ?? null
	const links = await resolvePackageAppLinks({
		env,
		viewer,
		...input,
	})
	if (!links) return actions
	return { ...actions, ...links }
}
