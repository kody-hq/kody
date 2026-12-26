import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { readSignupOrgSlug } from '#worker/orgs/signup-org-slug.ts'
import {
	brandPersonKeyedOwner,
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
import { mcpServerDisplayState } from '#worker/mcp-client/oauth-token-recovery.ts'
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
	loadOnboardingAgentState,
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
export async function loadChecklist(
	env: Env,
	userId: OwnerId,
	personId: OwnerId,
	username: string,
	hasMcpClient: boolean,
	options?: { hasAccessWin?: boolean; hasSecondMcpClient?: boolean },
): Promise<OnboardingChecklistLoaderData> {
	const [checklist, dismissed] = await Promise.all([
		deriveOnboardingChecklist({
			env,
			userId,
			personId,
			emailVerified: true,
			hasMcpClient,
			hasAccessWin: options?.hasAccessWin,
			hasSecondMcpClient: options?.hasSecondMcpClient,
		}),
		readOnboardingChecklistDismissed({ env, personId }),
	])
	return { username, items: checklist.items, dismissed }
}

async function attachOnboardingProgress(
	env: Env,
	userId: OwnerId,
	personId: OwnerId,
	username: string,
	onboarding: OnboardingLoaderData,
) {
	const [hasAccessWin, persistedPackageName, accessWinMemorySubject] =
		await Promise.all([
			loadOnboardingAccessWin(env, userId, personId),
			loadPersistedPackageName(env, userId),
			loadOnboardingAccessWinMemorySubject(env, userId),
		])
	onboarding.hasAccessWin = hasAccessWin
	onboarding.persistedPackageName = persistedPackageName
	onboarding.accessWinMemorySubject = accessWinMemorySubject
	onboarding.checklist = await loadChecklist(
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
}

export async function loadPersistedPackageName(
	env: Pick<Env, 'APP_DB'>,
	userId: OwnerId,
): Promise<string | null> {
	try {
		const packages = await listSavedPackagesByUserId(env.APP_DB, { userId })
		const name = packages[0]?.name?.trim()
		return name ? name : null
	} catch (error) {
		reportHandledError('load-persisted-package-name', error)
		return null
	}
}

/**
 * Official workspace MCP chooser cards for the wizard. When `userId` is set,
 * overlays saved MCP servers and hub connection state. Fails open to the
 * disconnected catalog so a hub or D1 blip never breaks the payload.
 */
async function loadOnboardingMcpChooserOverlay(
	env: Env,
	userId?: OwnerId | null,
) {
	if (!userId) return { settings: [], statusByServerId: undefined }
	try {
		const settings = await listMcpServerSettings({ env, userId })
		if (settings.length === 0) {
			return { settings: [], statusByServerId: undefined }
		}
		const snapshot = await loadMcpClientHubReadSnapshotOrNull({ env, userId })
		const statusByServerId = new Map(
			settings.map((setting) => {
				const server =
					snapshot?.servers.find((entry) => entry.serverId === setting.id) ??
					null
				const state = server ? mcpServerDisplayState(server) : 'unknown'
				return [
					setting.id,
					{
						connected: state === 'ready',
						authorizationPending:
							state !== 'authorization_failed' &&
							Boolean(server?.authorizationPending),
						state,
						error: mcpServerStatusError({ setting, snapshot: server }),
					},
				] as const
			}),
		)
		return { settings, statusByServerId }
	} catch (error) {
		reportHandledError('load-onboarding-mcp-chooser-overlay', error)
		return { settings: [], statusByServerId: undefined }
	}
}

export async function loadOnboardingFeaturedMcpServers(
	env: Env,
	userId?: OwnerId | null,
): Promise<Array<OnboardingFeaturedMcpServer>> {
	if (!userId) return listDisconnectedOnboardingFeaturedMcpServers()
	try {
		const overlay = await loadOnboardingMcpChooserOverlay(env, userId)
		if (overlay.settings.length === 0) {
			return listDisconnectedOnboardingFeaturedMcpServers()
		}
		return overlayOnboardingFeaturedMcpServers(overlay)
	} catch (error) {
		reportHandledError('load-onboarding-featured-mcp-servers', error)
		return listDisconnectedOnboardingFeaturedMcpServers()
	}
}

export async function loadOnboardingCustomMcpServers(
	env: Env,
	userId?: OwnerId | null,
): Promise<Array<OnboardingCustomMcpServer>> {
	if (!userId) return []
	const overlay = await loadOnboardingMcpChooserOverlay(env, userId)
	return listOnboardingCustomMcpServers(overlay)
}

async function loadOnboardingChooserMcpState(
	env: Env,
	request: Request,
	userId?: OwnerId | null,
): Promise<{
	featuredMcpServers: Array<OnboardingFeaturedMcpServer>
	customMcpServers: Array<OnboardingCustomMcpServer>
}> {
	const [overlay, listings] = await Promise.all([
		loadOnboardingMcpChooserOverlay(env, userId),
		loadOnboardingMcpChooserListings(env, request),
	])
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
}

async function loadOnboardingChooserFields(
	env: Env,
	request: Request,
	userId?: OwnerId | null,
) {
	const [featuredListings, chooser, featuredPlatformIntegrations] =
		await Promise.all([
			loadOnboardingFeaturedListings(env, request),
			loadOnboardingChooserMcpState(env, request, userId),
			loadPlatformIntegrationCatalog({
				env,
				userId: userId ?? null,
				order: onboardingFeaturedPlatformIntegrationSlugs,
			}),
		])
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
}

export async function loadOnboardingResumeProgress(
	env: Env,
	userId: OwnerId,
	personId: OwnerId,
): Promise<OnboardingWizardProgress> {
	// Agent connections belong to the person; the access win is scoped to the org.
	const helpers = await resolveOAuthHelpers<OAuthGrantListHelpers>(env)
	const [inbound, hasAccessWin] = await Promise.all([
		loadInboundMcpConnectionState(helpers, personId),
		loadOnboardingAccessWin(env, userId, personId),
	])
	return {
		hasMcpClient: inbound.uniqueClientCount > 0,
		hasAccessWin,
		hasSecondMcpClient: hasSecondConnectedMcpClient(inbound.agents),
	}
}

export async function readOnboardingIndexDestination(
	env: Env,
	request: Request,
	search: string,
) {
	const user = await readAuthenticatedAppUser(request, env)
	if (!user) return onboardingIndexRedirectHref(search)
	if (!user.emailVerified) {
		const redirectTo = normalizeRedirectTo(
			new URLSearchParams(search).get('redirectTo'),
		)
		return redirectTo
			? `/pending-verification?redirectTo=${encodeURIComponent(redirectTo)}`
			: '/pending-verification'
	}
	const progress = await loadOnboardingResumeProgress(
		env,
		personalOrgIdForPerson(user.mcpUser),
		brandPersonKeyedOwner(user.mcpUser.userId),
	)
	return onboardingIndexRedirectHref(search, progress)
}

async function withOnboardingHighlights(
	env: Env,
	data: OnboardingLoaderData,
	serverTiming?: Array<ServerTimingEntry>,
): Promise<OnboardingLoaderData> {
	if (!data.mcpServerUrl) {
		return { ...data, mcpHighlights: {} }
	}
	const snippets = collectOnboardingMcpSnippets(data.mcpServerUrl)
	const results = await highlightSnippets(env, snippets, { serverTiming })
	return {
		...data,
		mcpHighlights: highlightResultsByKey(snippets, results),
	}
}

export async function readOnboardingPageData(env: Env, request: Request) {
	const serverTiming: Array<ServerTimingEntry> = []
	const user = await readAuthenticatedAppUser(request, env)
	if (!user) {
		const { persistContext: _persistContext, ...chooser } =
			await pushServerTiming(serverTiming, 'listings', () =>
				loadOnboardingChooserFields(env, request),
			)
		const payload = await withOnboardingHighlights(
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
	const personId = brandPersonKeyedOwner(user.mcpUser.userId)
	const personalOrgId = personalOrgIdForPerson(user.mcpUser)
	const [chooser, agentState, personalOrgSlug] = await Promise.all([
		user.emailVerified
			? pushServerTiming(serverTiming, 'listings', () =>
					loadOnboardingChooserFields(env, request, personalOrgId),
				)
			: null,
		loadOnboardingAgentState(env, personId),
		user.emailVerified ? readSignupOrgSlug(env.APP_DB, personalOrgId) : null,
	])
	const onboarding = await loadOnboardingData({
		env,
		requestUrl: request.url,
		personId,
		agentState,
		username: user.username,
		personalOrgSlug,
		emailVerified: user.emailVerified,
		...chooser,
	})
	if (user.emailVerified)
		await attachOnboardingProgress(
			env,
			personalOrgId,
			personId,
			user.username,
			onboarding,
		)
	return {
		payload: await withOnboardingHighlights(env, onboarding, serverTiming),
		serverTiming,
		headers: undefined,
	}
}
