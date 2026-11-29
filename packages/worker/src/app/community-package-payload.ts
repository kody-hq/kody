// effect-edge: Promise callback for a framework or external API
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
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
import type { ServerTimingEntry } from '#worker/server-timing.ts'
export const highlightReadmeFences = Effect.fn(
	'community-package-payload.highlightReadmeFences',
)(function* (
	env: Env,
	readmeContent: string | null,
	serverTiming?: Array<ServerTimingEntry>,
): Effect.fn.Return<Array<HighlightedCode>, unknown> {
	if (!readmeContent) return []
	return yield* highlightMarkdownFences(env, readmeContent, { serverTiming })
})

export const readmeForPackagePage = Effect.fn(
	'community-package-payload.readmeForPackagePage',
)(function* (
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
		const loaded = yield* legacy(
			'community-package-payload.recordServerTiming',
			() =>
				recordServerTiming(
					'owner-readme',
					() => {
						return runEdge(
							Effect.gen(function* () {
								return yield* legacy(
									'community-package-payload.loadOwnerPackageReadme',
									() =>
										loadOwnerPackageReadme({
											env: input.env,
											request: input.request,
											userId: ownerUserId,
											sourceId: ownerSourceId,
										}),
								)
							}),
						)
					},
					input.request,
				),
		)
		readmeContent = loaded.content
		readmeCommit = loaded.commit
	}
	return {
		readmeContent,
		readmeCommit,
		readmeFences: yield* highlightReadmeFences(
			input.env,
			readmeContent,
			serverTiming,
		),
	}
})

export const loadCommunityDetailPayload = Effect.fn(
	'community-package-payload.loadCommunityDetailPayload',
)(function* (
	env: Env,
	request: Request,
	listingId: string,
	detail?: Effect.Success<ReturnType<typeof loadCommunityDetailData>>,
) {
	detail ??= yield* loadCommunityDetailData(env, request, listingId)
	if (!detail?.listing) return { kind: 'not_found' as const }
	const { listing, ownerPackage, username, viewerIsOwner } = detail
	const serverTiming: Array<ServerTimingEntry> = []
	const [readmeFences, hasAgentsDocs, imageBaseHref] = yield* Effect.all(
		[
			highlightReadmeFences(env, detail.listing.readmeContent, serverTiming),
			legacy('community-package-payload.recordServerTiming', () =>
				recordServerTiming(
					'agents-docs',
					() => {
						return runEdge(
							Effect.gen(function* () {
								return yield* legacy(
									'community-package-payload.loadPackagePageHasAgentsDocs',
									() =>
										loadPackagePageHasAgentsDocs({
											env,
											request,
											listingId,
											ownerSourceId: ownerPackage?.sourceId,
											viewerIsOwner,
										}),
								)
							}),
						)
					},
					request,
				),
			),
			Effect.sync(() =>
				resolvePackagePageReadmeImageBaseHref({
					listingId,
					ownerUsername: username,
					kodyId: listing.kodyId,
					usedListingReadme: true,
				}),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		kind: 'page' as const,
		serverTiming,
		data: {
			...detail,
			repoActions: yield* withPackageAppLinks(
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
		},
	}
})
export const loadCommunityPackagePayload = Effect.fn(
	'community-package-payload.loadCommunityPackagePayload',
)(function* (input: {
	env: Env
	request: Request
	username: string
	kodyId: string
	installOrg?: string | null
}) {
	const { env, request } = input
	const page = yield* legacy('community-package-payload.loadPackagePage', () =>
		loadPackagePage(input),
	)
	if (page.kind !== 'page') return page
	const serverTiming: Array<ServerTimingEntry> = []
	const [readme, hasAgentsDocs] = yield* Effect.all(
		[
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
			legacy('community-package-payload.recordServerTiming', () =>
				recordServerTiming(
					'agents-docs',
					() => {
						return runEdge(
							Effect.gen(function* () {
								return yield* legacy(
									'community-package-payload.loadPackagePageHasAgentsDocs',
									() =>
										loadPackagePageHasAgentsDocs({
											env,
											request,
											listingId: page.listing?.listing?.id,
											ownerSourceId: page.ownerPackage?.sourceId,
											viewerIsOwner: page.viewerIsOwner,
											ownerUserId: page.ownerUserId,
										}),
								)
							}),
						)
					},
					request,
				),
			),
		],
		{ concurrency: 'unbounded' },
	)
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
			repoActions: yield* legacy(
				'community-package-payload.buildPackageRepoActionsForPage',
				() => buildPackageRepoActionsForPage(page, env),
			),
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
		},
	}
})

const withPackageAppLinks = Effect.fn(
	'community-package-payload.withPackageAppLinks',
)(function* (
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
	const viewer =
		(yield* readAuthenticatedAppUser(request, env))?.mcpUser ?? null
	const links = yield* legacy(
		'community-package-payload.resolvePackageAppLinks',
		() =>
			resolvePackageAppLinks({
				env,
				viewer,
				...input,
			}),
	)
	if (!links) return actions
	return { ...actions, ...links }
})
