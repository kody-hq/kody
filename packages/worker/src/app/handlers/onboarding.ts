// effect-edge: server timing invokes Promise callbacks
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	personalOrgId,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	deriveOnboardingChecklist,
	loadOnboardingAccessWin,
	loadOnboardingAccessWinMemorySubject,
	readOnboardingChecklistDismissed,
} from '#mcp/onboarding-checklist.ts'
import { hasSecondConnectedMcpClient } from '#universal/onboarding-agent-ecosystems.ts'
import { loadInboundMcpConnectionState } from '#worker/connected-mcp-agents.ts'
import type { OAuthGrantListHelpers } from '#worker/oauth-grants.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { normalizeRedirectTo } from '#app/auth-redirect.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	loadOnboardingFeaturedListings,
	loadOnboardingMcpChooserListings,
} from '#app/community-data.ts'
import {
	loadMcpClientHubReadSnapshotOrNull,
	mcpServerStatusError,
} from '#mcp/capabilities/mcp-servers/shared.ts'
import { listMcpServerSettings } from '#worker/mcp-client/settings-service.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import {
	attachOnboardingMcpPackageListings,
	firstConnectedOnboardingWorkspaceLabel,
	listDisconnectedOnboardingFeaturedMcpServers,
	listOnboardingCustomMcpServers,
	overlayOnboardingFeaturedMcpServers,
} from '#universal/onboarding-mcp-chooser.ts'
import { firstInstalledOnboardingExampleName } from '#universal/onboarding-examples.ts'
import type {
	OnboardingChecklistLoaderData,
	OnboardingCustomMcpServer,
	OnboardingFeaturedMcpServer,
	OnboardingLoaderData,
} from '#universal/loader-data.ts'
import {
	loadOnboardingData,
	loadPublicOnboardingData,
} from '#app/onboarding-data.ts'
import { anonymousPersonalizedJsonCacheHeaders } from '#app/anonymous-html-cache.ts'
import {
	loadPlatformIntegrationCatalog,
	onboardingFeaturedPlatformIntegrationSlugs,
} from '#app/platform-integration-catalog.ts'
import {
	onboardingIndexRedirectHref,
	type OnboardingWizardProgress,
} from '#universal/onboarding-process.ts'
import {
	highlightResultsByKey,
	highlightSnippets,
} from '#app/highlight-code.ts'
import { collectOnboardingMcpSnippets } from '#universal/onboarding-mcp-clients.ts'
import {
	pushServerTiming,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'

/**
 * The checklist derives from existing signals (MCP grants, integrations,
 * saved packages), so it only computes for verified users — unverified
 * accounts have nothing to derive and should not pay the probes.
 */
export const loadChecklist = Effect.fn('onboarding.loadChecklist')(function* (
	env: Env,
	userId: OwnerId,
	personId: OwnerId,
	username: string,
	hasMcpClient: boolean,
	options?: { hasAccessWin?: boolean; hasSecondMcpClient?: boolean },
): Effect.fn.Return<OnboardingChecklistLoaderData, unknown> {
	const [checklist, dismissed] = yield* Effect.all(
		[
			legacy('onboarding.loadChecklist.deriveOnboardingChecklist', () =>
				deriveOnboardingChecklist({
					env,
					userId,
					personId,
					emailVerified: true,
					hasMcpClient,
					hasAccessWin: options?.hasAccessWin,
					hasSecondMcpClient: options?.hasSecondMcpClient,
				}),
			),
			legacy('onboarding.loadChecklist.readOnboardingChecklistDismissed', () =>
				readOnboardingChecklistDismissed({ env, personId }),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return { username, items: checklist.items, dismissed }
})

export const attachOnboardingProgress = Effect.fn(
	'onboarding.attachOnboardingProgress',
)(function* (
	env: Env,
	userId: OwnerId,
	personId: OwnerId,
	username: string,
	onboarding: OnboardingLoaderData,
) {
	const [hasAccessWin, persistedPackageName, accessWinMemorySubject] =
		yield* Effect.all(
			[
				legacy(
					'onboarding.attachOnboardingProgress.loadOnboardingAccessWin',
					() => loadOnboardingAccessWin(env, userId, personId),
				),
				loadPersistedPackageName(env, userId),
				legacy(
					'onboarding.attachOnboardingProgress.loadOnboardingAccessWinMemorySubject',
					() => loadOnboardingAccessWinMemorySubject(env, userId),
				),
			],
			{ concurrency: 'unbounded' },
		)
	onboarding.hasAccessWin = hasAccessWin
	onboarding.persistedPackageName = persistedPackageName
	onboarding.accessWinMemorySubject = accessWinMemorySubject
	onboarding.checklist = yield* loadChecklist(
		env,
		userId,
		personId,
		username,
		onboarding.hasMcpClient,
		{
			hasAccessWin,
			hasSecondMcpClient: onboarding.hasSecondMcpClient,
		},
	)
})

export const loadPersistedPackageName = Effect.fn(
	'onboarding.loadPersistedPackageName',
)(function* (
	env: Pick<Env, 'APP_DB'>,
	userId: OwnerId,
): Effect.fn.Return<string | null, unknown> {
	return yield* Effect.gen(function* () {
		const packages = yield* legacy(
			'onboarding.loadPersistedPackageName.listSavedPackagesByUserId',
			() => listSavedPackagesByUserId(env.APP_DB, { userId }),
		)
		const name = packages[0]?.name?.trim()
		return name ? name : null
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				return null
			}),
		),
	)
})

/**
 * Official workspace MCP chooser cards for the wizard. When `userId` is set,
 * overlays saved MCP servers and hub connection state. Fails open to the
 * disconnected catalog so a hub or D1 blip never breaks the payload.
 */
const loadOnboardingMcpChooserOverlay = Effect.fn(
	'onboarding.loadOnboardingMcpChooserOverlay',
)(function* (env: Env, userId?: OwnerId | null) {
	if (!userId) return { settings: [], statusByServerId: undefined }
	return yield* Effect.gen(function* () {
		const settings = yield* legacy(
			'onboarding.loadOnboardingMcpChooserOverlay.listMcpServerSettings',
			() => listMcpServerSettings({ env, userId }),
		)
		if (settings.length === 0) {
			return { settings: [], statusByServerId: undefined }
		}
		const snapshot = yield* legacy(
			'onboarding.loadOnboardingMcpChooserOverlay.loadMcpClientHubReadSnapshotOrNull',
			() => loadMcpClientHubReadSnapshotOrNull({ env, userId }),
		)
		const statusByServerId = new Map(
			settings.map((setting) => {
				const server =
					snapshot?.servers.find((entry) => entry.serverId === setting.id) ??
					null
				return [
					setting.id,
					{
						connected: server?.state === 'ready',
						authorizationPending: server?.authorizationPending ?? false,
						state: server?.state ?? 'unknown',
						error: mcpServerStatusError({ setting, snapshot: server }),
					},
				] as const
			}),
		)
		return { settings, statusByServerId }
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				return { settings: [], statusByServerId: undefined }
			}),
		),
	)
})

export const loadOnboardingFeaturedMcpServers = Effect.fn(
	'onboarding.loadOnboardingFeaturedMcpServers',
)(function* (
	env: Env,
	userId?: OwnerId | null,
): Effect.fn.Return<Array<OnboardingFeaturedMcpServer>, unknown> {
	if (!userId) return listDisconnectedOnboardingFeaturedMcpServers()
	return yield* Effect.gen(function* () {
		const overlay = yield* loadOnboardingMcpChooserOverlay(env, userId)
		if (overlay.settings.length === 0) {
			return listDisconnectedOnboardingFeaturedMcpServers()
		}
		return overlayOnboardingFeaturedMcpServers(overlay)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				return listDisconnectedOnboardingFeaturedMcpServers()
			}),
		),
	)
})

export const loadOnboardingCustomMcpServers = Effect.fn(
	'onboarding.loadOnboardingCustomMcpServers',
)(function* (
	env: Env,
	userId?: OwnerId | null,
): Effect.fn.Return<Array<OnboardingCustomMcpServer>, unknown> {
	if (!userId) return []
	const overlay = yield* loadOnboardingMcpChooserOverlay(env, userId)
	return listOnboardingCustomMcpServers(overlay)
})

const loadOnboardingChooserMcpState = Effect.fn(
	'onboarding.loadOnboardingChooserMcpState',
)(function* (
	env: Env,
	request: Request,
	userId?: OwnerId | null,
): Effect.fn.Return<
	{
		featuredMcpServers: Array<OnboardingFeaturedMcpServer>
		customMcpServers: Array<OnboardingCustomMcpServer>
	},
	unknown
> {
	const [overlay, listings] = yield* Effect.all(
		[
			loadOnboardingMcpChooserOverlay(env, userId),
			legacy(
				'onboarding.loadOnboardingChooserMcpState.loadOnboardingMcpChooserListings',
				() => loadOnboardingMcpChooserListings(env, request),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const featuredBase =
		overlay.settings.length === 0
			? listDisconnectedOnboardingFeaturedMcpServers()
			: overlayOnboardingFeaturedMcpServers(overlay)
	return {
		featuredMcpServers: attachOnboardingMcpPackageListings(
			featuredBase,
			listings,
		),
		customMcpServers: listOnboardingCustomMcpServers(overlay),
	}
})

export const loadOnboardingChooserFields = Effect.fn(
	'onboarding.loadOnboardingChooserFields',
)(function* (env: Env, request: Request, userId?: OwnerId | null) {
	const [featuredListings, chooser, featuredPlatformIntegrations] =
		yield* Effect.all(
			[
				legacy(
					'onboarding.loadOnboardingChooserFields.loadOnboardingFeaturedListings',
					() => loadOnboardingFeaturedListings(env, request),
				),
				loadOnboardingChooserMcpState(env, request, userId),
				legacy(
					'onboarding.loadOnboardingChooserFields.loadPlatformIntegrationCatalog',
					() =>
						loadPlatformIntegrationCatalog({
							env,
							userId: userId ?? null,
							order: onboardingFeaturedPlatformIntegrationSlugs,
						}),
				),
			],
			{ concurrency: 'unbounded' },
		)
	return {
		featuredListings,
		featuredMcpServers: chooser.featuredMcpServers,
		customMcpServers: chooser.customMcpServers,
		featuredPlatformIntegrations,
		persistContext: {
			connectedWorkspaceLabel: firstConnectedOnboardingWorkspaceLabel({
				featuredMcpServers: chooser.featuredMcpServers,
				customMcpServers: chooser.customMcpServers,
			}),
			installedExampleName:
				firstInstalledOnboardingExampleName(featuredListings),
		},
	}
})

const loadOnboardingResumeProgress = Effect.fn(
	'onboarding.loadOnboardingResumeProgress',
)(function* (
	env: Env,
	userId: OwnerId,
	personId: OwnerId,
): Effect.fn.Return<OnboardingWizardProgress, unknown> {
	const helpers = yield* legacy(
		'onboarding.loadOnboardingResumeProgress.resolveOAuthHelpers',
		() => resolveOAuthHelpers<OAuthGrantListHelpers>(env),
	)
	const [inbound, hasAccessWin] = yield* Effect.all(
		[
			legacy(
				'onboarding.loadOnboardingResumeProgress.loadInboundMcpConnectionState',
				() => loadInboundMcpConnectionState(helpers, personId),
			),
			legacy(
				'onboarding.loadOnboardingResumeProgress.loadOnboardingAccessWin',
				() => loadOnboardingAccessWin(env, userId, personId),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		hasMcpClient: inbound.uniqueClientCount > 0,
		hasAccessWin,
		hasSecondMcpClient: hasSecondConnectedMcpClient(inbound.agents),
	}
})

export const redirectOnboardingIndex = Effect.fn(
	'onboarding.redirectOnboardingIndex',
)(function* (env: Env, request: Request) {
	const requestUrl = new URL(request.url)
	const user = yield* legacy(
		'onboarding.redirectOnboardingIndex.readAuthenticatedAppUser',
		() =>
			readAuthenticatedAppUser(request, env, {
				prefetchFeatureFlags: true,
			}),
	)
	if (!user) {
		return Response.redirect(
			new URL(onboardingIndexRedirectHref(requestUrl.search), request.url),
			302,
		)
	}
	if (!user.emailVerified) {
		return redirectUnverifiedToPending(request)
	}
	const progress = yield* loadOnboardingResumeProgress(
		env,
		personalOrgIdForPerson(user.mcpUser),
		// OAuth connections are person-owned; the chooser inventory is org-owned.
		personalOrgId(user.mcpUser.userId),
	)
	return Response.redirect(
		new URL(
			onboardingIndexRedirectHref(requestUrl.search, progress),
			request.url,
		),
		302,
	)
})

export function redirectUnverifiedToPending(request: Request) {
	const requestUrl = new URL(request.url)
	const redirectTo = normalizeRedirectTo(
		requestUrl.searchParams.get('redirectTo'),
	)
	const pendingUrl = new URL('/pending-verification', requestUrl)
	if (redirectTo) {
		pendingUrl.searchParams.set('redirectTo', redirectTo)
	}
	return Response.redirect(pendingUrl, 302)
}

export const withOnboardingHighlights = Effect.fn(
	'onboarding.withOnboardingHighlights',
)(function* (
	env: Env,
	data: OnboardingLoaderData,
	serverTiming?: Array<ServerTimingEntry>,
): Effect.fn.Return<OnboardingLoaderData, unknown> {
	if (!data.mcpServerUrl) {
		return { ...data, mcpHighlights: {} }
	}
	const snippets = collectOnboardingMcpSnippets(data.mcpServerUrl)
	const results = yield* legacy(
		'onboarding.withOnboardingHighlights.highlightSnippets',
		() => highlightSnippets(env, snippets, { serverTiming }),
	)
	return {
		...data,
		mcpHighlights: highlightResultsByKey(snippets, results),
	}
})

export const readOnboardingPageData = Effect.fn(
	'onboarding.readOnboardingPageData',
)(function* (env: Env, request: Request) {
	const serverTiming: Array<ServerTimingEntry> = []
	const user = yield* legacy(
		'onboarding.readOnboardingPageData.readAuthenticatedAppUser',
		() => readAuthenticatedAppUser(request, env),
	)
	if (!user) {
		const { persistContext: _persistContext, ...chooser } = yield* legacy(
			'onboarding.readOnboardingPageData.pushServerTiming',
			() =>
				pushServerTiming(serverTiming, 'listings', () =>
					runEdge(loadOnboardingChooserFields(env, request)),
				),
		)
		const payload = yield* withOnboardingHighlights(
			env,
			{
				...loadPublicOnboardingData({ env, requestUrl: request.url }),
				...chooser,
			},
			serverTiming,
		)
		return {
			payload,
			serverTiming,
			headers: anonymousPersonalizedJsonCacheHeaders({
				personalized: false,
				request,
			}),
		}
	}
	// Keep unverified callers' setup fields empty until verification succeeds.
	const chooser = user.emailVerified
		? yield* legacy('onboarding.readOnboardingPageData.pushServerTiming', () =>
				pushServerTiming(serverTiming, 'listings', () =>
					runEdge(
						loadOnboardingChooserFields(
							env,
							request,
							personalOrgIdForPerson(user.mcpUser),
						),
					),
				),
			)
		: null
	const onboarding = yield* legacy(
		'onboarding.readOnboardingPageData.loadOnboardingData',
		() =>
			loadOnboardingData({
				env,
				requestUrl: request.url,
				personId: personalOrgId(user.mcpUser.userId),
				username: user.username,
				emailVerified: user.emailVerified,
				...chooser,
			}),
	)
	if (user.emailVerified)
		yield* attachOnboardingProgress(
			env,
			personalOrgIdForPerson(user.mcpUser),
			personalOrgId(user.mcpUser.userId),
			user.username,
			onboarding,
		)
	return {
		payload: yield* withOnboardingHighlights(env, onboarding, serverTiming),
		serverTiming,
		headers: undefined,
	}
})
