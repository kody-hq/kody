import { isOwnerRole } from '#worker/orgs/admin-role-rules.ts'
import { packageAppFolderApprovalReasonPrefix } from '#universal/capability-review-app-access.ts'
import {
	listNoticesForViewer,
	noticePayload,
} from '#worker/execution-contexts/notices.ts'
import {
	ownerIdFromStored,
	brandPersonKeyedOwner,
	type OwnerId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	deriveOnboardingChecklist,
	readOnboardingChecklistDismissed,
} from '#mcp/onboarding-checklist.ts'
import { listMemoriesByUserId } from '#mcp/memory/repo.ts'
import { listSecrets } from '#worker/secrets/service.ts'
import { getCachedMcpClientHubServers } from '#worker/mcp-client/hub-client.ts'
import type { McpClientHubSnapshot } from '#worker/mcp-client/types.ts'
import { listMcpServerSettings } from '#worker/mcp-client/settings-service.ts'
import { hasInboundMcpConnection } from '#worker/connected-mcp-agents.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { OAuthGrantListHelpers } from '#worker/oauth-grants.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import { readEntitlementUsageSnapshot } from '#worker/entitlements/usage-snapshot.ts'
import {
	getUserEntitlement,
	readPastIncludeStop,
} from '#worker/entitlements/service.ts'
import {
	loadSavedPackageViewerAccess,
	savedPackageViewerAllows,
} from '#worker/authorization/package-viewer-access.ts'
import { listHeldForApprovalPackages } from '#worker/package-capabilities/held-for-approval.ts'
import { readPackageAppsRunsAs } from '#worker/package-runtime/package-app-authority.ts'
import { listPackageAppProfileReviews } from '#worker/package-runtime/package-app-profile.ts'
import { packageAppUsageReachesBreakerThreshold } from '#worker/package-runtime/package-app-usage-breaker.ts'
import { listJoinedIntegrations } from '#worker/integrations/service.ts'
import { cronRunoutAlert } from '#worker/jobs/cron-credits.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { listEnablementsForOrg } from '#worker/enablements/repo.ts'
import type { EnablementRecord } from '#worker/enablements/types.ts'
import { readOfficialDiscordMembershipForUser } from '#worker/discord/guild-membership.ts'
import { summarizeRunRecords } from '#worker/run-records/service.ts'
import { accountActivitySummaryWindowMs } from '#universal/account-activity-filters.ts'
import { computeOverageWarningResourceLabels } from '#universal/compute-overage.ts'
import { routes } from '#universal/routes.ts'
import { orgUsagePath } from '#universal/org-pages.ts'
import {
	buildWaitingItems,
	buildWaitingOnboardingItems,
	isUnexpiredEpochMs,
	isWaitingMcpServerState,
	waitingFirstUseIds,
	type WaitingExpiredSecretSignal,
	type WaitingFirstUseId,
	type WaitingIntegrationAuthSignal,
	type WaitingItem,
	type WaitingMcpServerSignal,
	type WaitingPausedEnablementSignal,
	type WaitingSignals,
} from '#universal/waiting.ts'

import { getOrgById, loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	checkOrgWide,
	checkPermission,
	computeEffectivePermissions,
	listScopeIncludes,
	packageResource,
	resourceListScope,
	type EffectivePermissions,
} from '#worker/authorization/authorize.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
export type DeriveWaitingUser = {
	userId: number
	stableUserId: OwnerId
	/** Person id for probes that are not org-owned, such as agent OAuth grants. */
	actorStableUserId?: OwnerId
	/** The signed-in person, for their role in the org. */
	personId: PersonId
	email: string
	username: string
	emailVerified: boolean
	/**
	 * The caller's request, so credential scopes and profiles narrow what
	 * Waiting shows. Without one (or for another org) the person's own org
	 * binding decides.
	 */
	request?: RequestContext | null
}

type WaitingEnv = Env & {
	OAUTH_PROVIDER?: OAuthGrantListHelpers
}

/**
 * Current-state waiting queue for one signed-in user. Every probe fails open
 * so a storage blip cannot hide the page or invent another user's items.
 */
export async function deriveWaitingItems(input: {
	env: WaitingEnv
	user: DeriveWaitingUser
	orgSlug: string
	now?: Date
	includeStatus?: boolean
	includeOnboarding?: boolean
	waitUntil?: (promise: Promise<unknown>) => void
}): Promise<Array<WaitingItem>> {
	const signals = await collectWaitingSignals(input)
	return buildWaitingItems(signals, input.orgSlug)
}

/**
 * Same queue as `deriveWaitingItems`, for an MCP caller: the person's queue in
 * the org their connection is bound to (their personal org when unbound).
 * Fail-open: missing user or a probe blip returns no items.
 */
export async function deriveWaitingItemsForStableUser(input: {
	env: WaitingEnv
	personId: PersonId
	orgId?: OwnerId | null
	email: string
	request?: RequestContext | null
	now?: Date
	waitUntil?: (promise: Promise<unknown>) => void
}): Promise<Array<WaitingItem>> {
	try {
		const userRow = await input.env.APP_DB.prepare(
			`SELECT id, username, email_verified_at, personal_org_id FROM users WHERE stable_user_id = ? ${andLiveDeletedAtSql()} LIMIT 1`,
		)
			.bind(input.personId)
			.first<{
				id: number
				username: string
				email_verified_at: string | null
				personal_org_id: string
			}>()
		if (!userRow) return []
		// person-keyed (not personal org): agent OAuth grants and similar
		const actorStableUserId = brandPersonKeyedOwner(input.personId)
		const orgId =
			input.orgId ??
			(await loadPersonalOrgIdForPerson(input.env.APP_DB, input.personId))
		const org = await getOrgById(input.env.APP_DB, orgId).catch(
			(error: unknown) => {
				reportHandledError('derive-waiting-items-org-read', error)
				return null
			},
		)
		const orgSlug =
			org?.slug?.trim() ||
			input.request?.org.slug?.trim() ||
			(userRow.username?.trim() ?? '')
		const items = await deriveWaitingItems({
			env: input.env,
			user: {
				userId: userRow.id,
				stableUserId: orgId,
				actorStableUserId,
				personId: input.personId,
				email: input.email,
				username: userRow.username,
				emailVerified: Boolean(userRow.email_verified_at),
				request: input.request ?? null,
			},
			orgSlug,
			now: input.now,
			waitUntil: input.waitUntil,
		})
		if (input.orgId && input.orgId !== userRow.personal_org_id) return items
		const usagePath = orgUsagePath(orgSlug)
		return items.map((item) =>
			item.kind === 'entitlement' &&
			item.href === usagePath &&
			item.severity === 'block'
				? { ...item, href: routes.accountUsage.href() }
				: item,
		)
	} catch (error) {
		reportHandledError('derive-waiting-items-for-stable-user-read', error)
		return []
	}
}

function readScheduledJobCount(env: Env, ownerId: OwnerId) {
	return Promise.resolve().then(() =>
		jobsData(env).countJobsForUser({ userId: ownerId }),
	)
}

function checkFirstJob(count: Promise<number>) {
	return count.then(
		(value) => value > 0,
		(error: unknown) => {
			reportHandledError('probe-has-job-read', error)
			return null
		},
	)
}

/**
 * What the viewer may do in the org Waiting reads. Every org-owned signal is
 * filtered by it, so Waiting never shows more than the Credentials, Packages,
 * Activity, or Usage pages would. Fails closed to no access.
 */
async function loadWaitingViewerAccess(
	env: Env,
	user: DeriveWaitingUser,
): Promise<EffectivePermissions | null> {
	try {
		if (user.request && user.request.org.id === user.stableUserId) {
			return await computeEffectivePermissions({ env, request: user.request })
		}
		const resolved = await loadSavedPackageViewerAccess({
			env,
			viewer: { userId: user.personId, username: user.username },
			ownerId: user.stableUserId,
		})
		return resolved?.access ?? null
	} catch (error) {
		reportHandledError('waiting-viewer-access-read', error)
		return null
	}
}

function credentialVisibility(
	access: EffectivePermissions | null,
	permission: 'integration:read' | 'secret:use',
) {
	if (!access) return () => false
	const scope = resourceListScope(access, permission, 'credential')
	return (credentialId: string | null | undefined) =>
		Boolean(credentialId) && listScopeIncludes(scope, credentialId!)
}

function packageAllowed(
	access: EffectivePermissions | null,
	permission: 'package:read' | 'package:publish',
	orgId: string,
	packageId: string,
) {
	return (
		access !== null &&
		checkPermission(
			access,
			permission,
			packageResource({ id: packageId, userId: orgId }),
		).allowed
	)
}

export async function collectWaitingStatus(input: {
	env: Env
	user: DeriveWaitingUser
	now?: Date
	access?: Promise<EffectivePermissions | null>
}) {
	const { env, user } = input
	const now = input.now ?? new Date()
	const access = await (input.access ?? loadWaitingViewerAccess(env, user))
	// Run history is Activity's org-wide `job:read`; plan usage is the Usage
	// page's `billing:read`.
	const mayReadJobs =
		access !== null && checkOrgWide(access, 'job:read').allowed
	const mayReadUsage =
		access !== null && checkPermission(access, 'billing:read').allowed
	if (!mayReadJobs && !mayReadUsage) {
		return { errorRate: null, entitlementCaps: [], firstJob: null }
	}
	const scheduledJobCount = readScheduledJobCount(env, user.stableUserId)
	const [errorRate, entitlementCaps, firstJob, cronRunout] = await Promise.all([
		mayReadJobs ? collectErrorRate(env, user.stableUserId, now) : null,
		mayReadUsage
			? collectEntitlementCaps(env, user, now, scheduledJobCount)
			: [],
		mayReadJobs ? checkFirstJob(scheduledJobCount) : null,
		mayReadUsage
			? cronRunoutAlert(env, user.stableUserId, now, 'waiting')
			: false,
	])
	return {
		...(cronRunout ? { cronRunout: true as const } : {}),
		errorRate,
		entitlementCaps,
		firstJob,
	}
}

export async function collectWaitingOnboardingItems(input: {
	env: WaitingEnv
	user: DeriveWaitingUser
	orgSlug: string
}) {
	const { env, user, orgSlug } = input
	const personId = user.actorStableUserId ?? user.stableUserId
	if (await readOnboardingChecklistDismissed({ env, personId })) return []
	const hasMcpClient = await userHasMcpOAuthGrants(env, personId)
	// The other checklist steps are covered by the verification and first-use
	// reminders already in Waiting. Only the connection steps are shown here.
	return buildWaitingOnboardingItems(
		{
			username: user.username,
			emailVerified: user.emailVerified,
			onboardingDismissed: false,
			onboardingRemaining: hasMcpClient
				? ['connect-second-agent']
				: ['connect-agent', 'connect-second-agent'],
		},
		orgSlug,
	)
}

export async function collectWaitingSignals(input: {
	env: WaitingEnv
	user: DeriveWaitingUser
	now?: Date
	includeStatus?: boolean
	includeOnboarding?: boolean
	waitUntil?: (promise: Promise<unknown>) => void
}): Promise<WaitingSignals> {
	const now = input.now ?? new Date()
	const { env, user } = input
	const accessRead = loadWaitingViewerAccess(env, user)

	const packagesRead = Promise.all([
		probe(() =>
			listSavedPackagesByUserId(env.APP_DB, {
				userId: user.stableUserId,
			}),
		),
		accessRead,
	]).then(([packages, access]): typeof packages =>
		packages.ok
			? {
					ok: true,
					value: packages.value.filter((pkg) =>
						packageAllowed(access, 'package:read', user.stableUserId, pkg.id),
					),
				}
			: packages,
	)
	const ownedAppsRead = packagesRead.then(async (packages) => {
		const apps = packages.ok ? packages.value.filter((pkg) => pkg.hasApp) : []
		if (apps.length === 0) return []
		try {
			const binding = await loadOrgBindingForOrg(
				env.APP_DB,
				user.personId,
				user.stableUserId,
			)
			return isOwnerRole(binding?.role) ? apps : []
		} catch (error) {
			reportHandledError('waiting-app-owner-read', error)
			return []
		}
	})
	const statusRead =
		input.includeStatus === false
			? { errorRate: null, entitlementCaps: [], firstJob: null }
			: collectWaitingStatus({ env, user, now, access: accessRead })

	const [
		hasMcpClient,
		mcpServers,
		integrationsProbe,
		secretsProbe,
		packagesProbe,
		mergeRequestsProbe,
		appAccessApprovalsProbe,
		pendingEmailChange,
		status,
		activationStamps,
		firstMemory,
		discordJoined,
		enablementsProbe,
		contextNoticesProbe,
		heldPublishesProbe,
		appsWithoutRunsAsProbe,
		appCallsDeniedProbe,
		sessionAnalyticsChoice,
	] = await Promise.all([
		input.includeOnboarding === false
			? false
			: userHasMcpOAuthGrants(env, user.actorStableUserId ?? user.stableUserId),
		Promise.all([
			collectMcpServerSignals(env, user.stableUserId, input.waitUntil),
			accessRead,
		]).then(([servers, access]) => {
			const visible = credentialVisibility(access, 'integration:read')
			return servers.filter((server) => visible(server.id))
		}),
		Promise.all([
			probe(() => listJoinedIntegrations({ env, userId: user.stableUserId })),
			accessRead,
		]).then(([integrations, access]): typeof integrations => {
			if (!integrations.ok) return integrations
			const visible = credentialVisibility(access, 'integration:read')
			return {
				ok: true,
				value: integrations.value.filter((joined) =>
					visible(joined.connection.credentialId),
				),
			}
		}),
		Promise.all([
			probe(() =>
				listSecrets({
					env,
					userId: user.stableUserId,
					scope: 'user',
				}),
			),
			accessRead,
		]).then(([secrets, access]): typeof secrets => {
			if (!secrets.ok) return secrets
			const visible = credentialVisibility(access, 'secret:use')
			return {
				ok: true,
				value: secrets.value.filter((secret) => visible(secret.credentialId)),
			}
		}),
		packagesRead,
		packagesRead.then((packages) =>
			probe(() =>
				collectMergeRequestSignals({
					env,
					user,
					packages: packages.ok ? packages.value : [],
				}),
			),
		),
		packagesRead.then((packages) =>
			probe(() =>
				collectAppAccessApprovalSignals({
					env,
					user,
					packages: packages.ok ? packages.value : [],
				}),
			),
		),
		collectPendingEmailChange(env, user.userId, now),
		statusRead,
		probeActivationStamps(
			env.APP_DB,
			user.actorStableUserId ?? user.stableUserId,
		),
		probeHasMemory(env.APP_DB, user.stableUserId),
		readOfficialDiscordMembershipForUser({
			env,
			userId: user.userId,
		}),
		// The viewer's own enablements in this org, never another member's.
		probe(() =>
			listEnablementsForOrg({
				db: env.APP_DB,
				orgId: user.stableUserId,
				enablerUserId: user.actorStableUserId ?? user.stableUserId,
			}),
		),
		probe(() =>
			listNoticesForViewer(env.APP_DB, {
				userId: user.actorStableUserId ?? user.stableUserId,
				orgId: user.stableUserId,
			}),
		),
		Promise.all([packagesRead, accessRead]).then(([packages, access]) =>
			probe(() =>
				listHeldForApprovalPackages(
					env.APP_DB,
					packages.ok
						? packages.value.filter((pkg) =>
								packageAllowed(
									access,
									'package:publish',
									user.stableUserId,
									pkg.id,
								),
							)
						: [],
				),
			),
		),
		ownedAppsRead.then((apps) =>
			probe(() => appsWithoutRunsAs(env, user.stableUserId, apps)),
		),
		ownedAppsRead.then((apps) =>
			probe(() => appCallsDenied(env, user.stableUserId, apps, now.getTime())),
		),
		collectSessionAnalyticsChoice(env.APP_DB, user),
	])

	// A failed package probe leaves both inputs unknown so the checklist
	// re-derives them itself.
	const checklist =
		input.includeOnboarding === false
			? { items: [], complete: true }
			: await deriveOnboardingChecklist({
					env,
					personId: user.actorStableUserId ?? user.stableUserId,
					userId: user.stableUserId,
					emailVerified: user.emailVerified,
					hasMcpClient,
					...(packagesProbe.ok && {
						hasAccessWin: !!(
							activationStamps?.first_search_at ||
							activationStamps?.first_execute_at ||
							firstMemory ||
							packagesProbe.value.length
						),
						savedPackageCount: packagesProbe.value.length,
					}),
					now,
				}).catch((error: unknown) => {
					reportHandledError(
						'collect-waiting-signals-onboarding-checklist',
						error,
					)
					return { items: [], complete: true }
				})

	return {
		username: user.username,
		emailVerified: user.emailVerified,
		onboardingDismissed:
			Boolean(activationStamps?.onboarding_checklist_dismissed_at?.trim()) ||
			checklist.complete,
		onboardingRemaining: checklist.items
			.filter((item) => !item.done)
			.map((item) => item.id),
		mcpServers,
		integrationAuth: integrationsProbe.ok
			? reconnectableIntegrationAuth(integrationsProbe.value)
			: [],
		pausedEnablements: enablementsProbe.ok
			? pausedEnablementSignals(
					enablementsProbe.value,
					packagesProbe.ok ? packagesProbe.value : [],
				)
			: [],
		expiredSecrets: secretsProbe.ok
			? expiredUserSecrets(secretsProbe.value)
			: [],
		mergeRequests: mergeRequestsProbe.ok ? mergeRequestsProbe.value : [],
		appAccessApprovals: appAccessApprovalsProbe.ok
			? appAccessApprovalsProbe.value
			: [],
		heldPublishes: heldPublishesProbe.ok
			? heldPublishesProbe.value.map((held) => ({
					id: held.packageId,
					name: held.name,
					kodyId: held.kodyId,
					servingCommit: held.servingCommit,
					heldCommit: held.heldCommit,
				}))
			: [],
		appsWithoutRunsAs: appsWithoutRunsAsProbe.ok
			? appsWithoutRunsAsProbe.value
			: [],
		appCallsDenied: appCallsDeniedProbe.ok ? appCallsDeniedProbe.value : [],
		pendingEmailChange,
		...('cronRunout' in status && status.cronRunout
			? { cronRunout: true as const }
			: {}),
		errorRate: status.errorRate,
		entitlementCaps: status.entitlementCaps,
		sessionAnalyticsChoice,
		contextNotices: contextNoticesProbe.ok
			? contextNoticesProbe.value.map((notice) => ({
					contextId: notice.contextId,
					contextName: notice.contextName,
					kind: notice.kind,
					summary: noticePayload(notice, '').summary,
				}))
			: [],
		firstUseMissing: collectFirstUseMissing({
			search: activationStamp(activationStamps, 'first_search_at'),
			memory: firstMemory,
			execute: activationStamp(activationStamps, 'first_execute_at'),
			package: combineFirstPackage(
				activationStamp(activationStamps, 'first_saved_package_at'),
				packagesProbe,
			),
			job: status.firstJob,
			integration: integrationsProbe.ok
				? integrationsProbe.value.length > 0
				: null,
			secret: secretsProbe.ok
				? secretsProbe.value.some((secret) => !secret.disconnected)
				: null,
			discord: discordJoined,
		}),
	}
}

/**
 * The org has not answered the session analytics question and the viewer is
 * an Owner or Admin, the roles that can answer it. Fails closed to no item.
 */
async function collectSessionAnalyticsChoice(
	db: D1Database,
	user: DeriveWaitingUser,
) {
	try {
		const row = await db
			.prepare(
				`SELECT o.display_name, o.slug
				 FROM orgs o
				 JOIN org_memberships m ON m.org_id = o.id
				 WHERE o.id = ? AND m.user_id = ? AND m.role IN ('owner', 'admin')
				   AND m.deleted_at IS NULL AND o.deleted_at IS NULL
				   AND o.session_analytics = 'unset'
				 LIMIT 1`,
			)
			.bind(user.stableUserId, user.actorStableUserId ?? user.stableUserId)
			.first<{ display_name: string | null; slug: string }>()
		return row ? { orgName: row.display_name?.trim() || row.slug } : null
	} catch (error) {
		reportHandledError('collect-session-analytics-choice-read', error)
		return null
	}
}

type Probe<T> = { ok: true; value: T } | { ok: false }

async function probe<T>(fn: () => Promise<T>): Promise<Probe<T>> {
	try {
		return { ok: true, value: await fn() }
	} catch {
		return { ok: false }
	}
}

function collectFirstUseMissing(
	signals: Record<WaitingFirstUseId, boolean | null>,
): Array<WaitingFirstUseId> {
	return waitingFirstUseIds.filter((id) => signals[id] === false)
}

function combineFirstPackage(
	stamp: boolean | null,
	packagesProbe: Probe<Array<{ lockedAt: string | null }>>,
): boolean | null {
	const hasSavedPackage = packagesProbe.ok && packagesProbe.value.length > 0
	if (stamp === true || hasSavedPackage) return true
	if (stamp === false && packagesProbe.ok && packagesProbe.value.length === 0) {
		return false
	}
	return null
}

/**
 * `OAUTH_PROVIDER` is injected only inside the provider's `fetch` wrapper on
 * origin. The `waitingSummary` capability and search-tool waiting hints also
 * run in the sessionful `MCP` Durable Object on kody-platform, where
 * `resolveOAuthHelpers` builds the same helpers through the library.
 */
async function userHasMcpOAuthGrants(env: WaitingEnv, stableUserId: OwnerId) {
	try {
		const helpers = await resolveOAuthHelpers<OAuthGrantListHelpers>(env)
		return await hasInboundMcpConnection(helpers, stableUserId)
	} catch (error) {
		reportHandledError('user-has-mcp-oauth-grants-read', error)
		return false
	}
}

async function collectMcpServerSignals(
	env: Env,
	userId: OwnerId,
	waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Array<WaitingMcpServerSignal>> {
	const settings = await listMcpServerSettings({ env, userId }).catch(
		(error: unknown): Awaited<ReturnType<typeof listMcpServerSettings>> => {
			reportHandledError('collect-mcp-server-signals-settings-read', error)
			return []
		},
	)
	const enabled = settings.filter((server) => server.enabled)
	if (enabled.length === 0) return []

	let snapshot: Pick<McpClientHubSnapshot, 'servers'>
	try {
		snapshot = await getCachedMcpClientHubServers({
			env,
			userId,
			waitUntil,
		})
	} catch (error) {
		reportHandledError('collect-mcp-server-signals-hub-read', error)
		// A hub blip must not invent reconnect cards for every enabled server.
		return []
	}
	const byId = new Map(
		snapshot.servers.map((server) => [server.serverId, server]),
	)

	const items: Array<WaitingMcpServerSignal> = []
	for (const server of enabled) {
		const live = byId.get(server.id)
		if (!live || !isWaitingMcpServerState(live.state)) continue
		items.push({
			id: server.id,
			name: server.name,
			state: live.state,
			error: live.error ?? null,
		})
	}
	return items
}

function reconnectableIntegrationAuth(
	rows: Awaited<ReturnType<typeof listJoinedIntegrations>>,
): Array<WaitingIntegrationAuthSignal> {
	const items: Array<WaitingIntegrationAuthSignal> = []
	for (const joined of rows) {
		const failure = joined.connection.lastAuthFailure
		if (!failure?.reconnectable) continue
		items.push({
			name: joined.connection.name,
			accountLabel: joined.connection.accountLabel,
			lane: joined.lane,
			reason: failure.reason,
			httpStatus: failure.httpStatus ?? null,
			provider: joined.app.provider,
		})
	}
	return items
}

function pausedEnablementSignals(
	enablements: Array<EnablementRecord>,
	packages: Array<{ id: string; name: string }>,
): Array<WaitingPausedEnablementSignal> {
	const packageNames = new Map(packages.map((pkg) => [pkg.id, pkg.name]))
	const signals: Array<WaitingPausedEnablementSignal> = []
	for (const enablement of enablements) {
		if (!enablement.pause) continue
		signals.push({
			id: enablement.id,
			triggerKind: enablement.triggerKind,
			triggerName: enablement.triggerName,
			packageName: enablement.packageId
				? (packageNames.get(enablement.packageId) ?? null)
				: null,
			reason: enablement.pause.reason,
			resourceType: enablement.pause.resourceType,
			resourceId: enablement.pause.resourceId,
		})
	}
	return signals
}

function expiredUserSecrets(
	secrets: Awaited<ReturnType<typeof listSecrets>>,
): Array<WaitingExpiredSecretSignal> {
	return secrets
		.filter((secret) => secret.ttlMs != null && secret.ttlMs <= 0)
		.map((secret) => ({ name: secret.name }))
}

/** Called after verifying the viewer owns the organization. */
async function appsWithoutRunsAs(
	env: WaitingEnv,
	orgId: string,
	apps: Awaited<ReturnType<typeof listSavedPackagesByUserId>>,
) {
	const runsAsByApp = await readPackageAppsRunsAs(env.APP_DB, {
		orgId: ownerIdFromStored(orgId),
		packageIds: apps.map((pkg) => pkg.id),
	}).catch((error: unknown) => {
		console.warn(
			'waiting: could not read who apps run as, so their app-runs-as items are omitted',
			error,
		)
		return null
	})
	if (!runsAsByApp) return []
	return apps.flatMap((pkg) => {
		const read = runsAsByApp.get(pkg.id)
		if (read?.status === 'rejected') {
			console.warn(
				'waiting: could not read who an app runs as, so its app-runs-as item is omitted',
				read.reason,
			)
			return []
		}
		return read?.value.status === 'unavailable'
			? [{ id: pkg.id, name: pkg.name, message: read.value.message }]
			: []
	})
}

const appCallDeniedWindowDays = 7

/**
 * Owners only: calls an app's hidden publisher profile was denied in the last
 * week that its grants have not been set again since (ADR 0104).
 */
async function appCallsDenied(
	env: WaitingEnv,
	orgId: string,
	packages: Awaited<ReturnType<typeof listSavedPackagesByUserId>>,
	now: number,
) {
	if (packages.length === 0) return []
	const apps = new Map(packages.map((pkg) => [pkg.id, pkg]))
	const since = new Date(now - appCallDeniedWindowDays * 86_400_000)
		.toISOString()
		.slice(0, 10)
	const { results } = await env.APP_DB.prepare(
		`SELECT r.package_id, r.call_name
		 FROM package_app_authority_rejections r
		 LEFT JOIN package_app_authority a
			ON a.package_id = r.package_id AND a.owner_id = r.owner_id
		 WHERE r.owner_id = ? AND r.difference_kind = 'profile_denied'
			AND r.day >= ?
			AND r.package_id IN (SELECT value FROM json_each(?))
		 GROUP BY r.package_id, r.call_name
		 HAVING max(r.last_seen_at) > coalesce(max(a.profile_grants_applied_at), '')
		 ORDER BY max(r.last_seen_at) DESC
		 LIMIT 20`,
	)
		.bind(orgId, since, JSON.stringify([...apps.keys()]))
		.all<{ package_id: string; call_name: string }>()
	return results.flatMap((row) => {
		const pkg = apps.get(row.package_id)
		return pkg
			? [
					{
						id: pkg.id,
						name: pkg.name,
						kodyId: pkg.kodyId,
						callName: row.call_name,
					},
				]
			: []
	})
}

/**
 * Open merge requests per package, only on packages the viewer may merge
 * (`package:publish`, the same check as merging one). A protected package
 * with nothing open has no item.
 */
export async function collectMergeRequestSignals(input: {
	env: Env
	user: Pick<DeriveWaitingUser, 'stableUserId' | 'personId' | 'username'>
	packages: ReadonlyArray<{ id: string; name: string; kodyId: string }>
}) {
	const { env, user } = input
	if (input.packages.length === 0) return []
	const { results } = await env.APP_DB.prepare(
		`SELECT package_id, COUNT(*) AS request_count
		FROM package_merge_requests
		WHERE owner_user_id = ? AND status = 'open'
		GROUP BY package_id`,
	)
		.bind(user.stableUserId)
		.all<{ package_id: string; request_count: number }>()
	const counts = new Map(
		results.map((row) => [row.package_id, row.request_count]),
	)
	const open = input.packages.filter((pkg) => (counts.get(pkg.id) ?? 0) > 0)
	if (open.length === 0) return []
	const access = await loadSavedPackageViewerAccess({
		env,
		viewer: { userId: user.personId, username: user.username },
		ownerId: user.stableUserId,
	})
	return open
		.filter((pkg) =>
			savedPackageViewerAllows(access, 'package:publish', {
				ownerId: user.stableUserId,
				packageId: pkg.id,
			}),
		)
		.map((pkg) => ({
			id: pkg.id,
			name: pkg.name,
			kodyId: pkg.kodyId,
			count: counts.get(pkg.id) ?? 0,
		}))
}

/**
 * Private apps whose access waits for an owner (ADR 0104), only on packages
 * the viewer may approve (`package:publish`, the same check as approving).
 */
async function collectAppAccessApprovalSignals(input: {
	env: Env
	user: Pick<DeriveWaitingUser, 'stableUserId' | 'personId' | 'username'>
	packages: ReadonlyArray<{
		id: string
		name: string
		kodyId: string
		hasApp: boolean
		isInternetVisible: boolean
	}>
}) {
	const { env, user } = input
	const apps = input.packages.filter(
		(pkg) => pkg.hasApp && !pkg.isInternetVisible,
	)
	if (apps.length === 0) return []
	const reviews = await listPackageAppProfileReviews({
		db: env.APP_DB,
		orgId: user.stableUserId,
		packageIds: apps.map((pkg) => pkg.id),
	})
	const pending = apps.filter(
		(pkg) => reviews.get(pkg.id)?.status === 'pending',
	)
	if (pending.length === 0) return []
	const access = await loadSavedPackageViewerAccess({
		env,
		viewer: { userId: user.personId, username: user.username },
		ownerId: user.stableUserId,
	})
	return pending
		.filter((pkg) =>
			savedPackageViewerAllows(access, 'package:publish', {
				ownerId: user.stableUserId,
				packageId: pkg.id,
			}),
		)
		.map((pkg) => {
			const folderReasons = reviews
				.get(pkg.id)
				?.reasons.filter((reason) =>
					reason.startsWith(packageAppFolderApprovalReasonPrefix),
				)
			return {
				id: pkg.id,
				name: pkg.name,
				kodyId: pkg.kodyId,
				...(folderReasons?.length ? { folderReasons } : {}),
			}
		})
}

type ActivationStampRow = {
	first_search_at: string | null
	first_execute_at: string | null
	first_saved_package_at: string | null
	onboarding_checklist_dismissed_at: string | null
}

/** `null` (missing row or read failure) means every stamp is unknown. */
async function probeActivationStamps(db: D1Database, userId: OwnerId) {
	try {
		return await db
			.prepare(
				`SELECT first_search_at, first_execute_at, first_saved_package_at,
				        onboarding_checklist_dismissed_at
				 FROM users
				 WHERE stable_user_id = ?
				 ${andLiveDeletedAtSql()} LIMIT 1`,
			)
			.bind(userId)
			.first<ActivationStampRow>()
	} catch (error) {
		reportHandledError('probe-activation-stamps-read', error)
		return null
	}
}

function activationStamp(
	row: ActivationStampRow | null,
	column: keyof ActivationStampRow,
) {
	return row ? Boolean(row[column]) : null
}

async function probeHasMemory(db: D1Database, userId: OwnerId) {
	try {
		const rows = await listMemoriesByUserId(db, userId, { limit: 1 })
		return rows.length > 0
	} catch (error) {
		reportHandledError('probe-has-memory-read', error)
		return null
	}
}

async function collectPendingEmailChange(env: Env, userId: number, now: Date) {
	try {
		const row = await env.APP_DB.prepare(
			`SELECT new_email, expires_at
			 FROM pending_email_changes
			 WHERE user_id = ?
			 ORDER BY expires_at DESC
			 LIMIT 1`,
		)
			.bind(userId)
			.first<{ new_email: string; expires_at: number }>()
		if (!row || !isUnexpiredEpochMs(Number(row.expires_at), now)) {
			return null
		}
		const email = row.new_email?.trim()
		return email ? email : null
	} catch (error) {
		reportHandledError('collect-pending-email-change-read', error)
		return null
	}
}

async function collectErrorRate(env: Env, userId: OwnerId, now: Date) {
	try {
		// Count open (untriaged) Activity errors in the same 7-day window as
		// `/account/activity`. Monthly usage_rollups never drop when the user
		// ignores or resolves a run, so they cannot be the Waiting gate.
		const summary = await summarizeRunRecords({
			env,
			userId,
			since: new Date(
				now.getTime() - accountActivitySummaryWindowMs,
			).toISOString(),
		})
		return {
			errorCount: summary.errors,
			eventCount: summary.total,
		}
	} catch (error) {
		reportHandledError('collect-error-rate-read', error)
		return null
	}
}

async function hasSavedPackageApp(db: D1Database, orgId: OwnerId) {
	try {
		return Boolean(
			await db
				.prepare(
					`SELECT 1 FROM saved_packages
					 WHERE user_id = ? AND has_app = 1${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(orgId)
				.first(),
		)
	} catch (error) {
		reportHandledError('collect-waiting-saved-app-read', error)
		return false
	}
}

async function collectEntitlementCaps(
	env: Env,
	user: DeriveWaitingUser,
	now: Date,
	scheduledJobCount: Promise<number>,
): Promise<WaitingSignals['entitlementCaps']> {
	try {
		const entitlement = await getUserEntitlement(env.APP_DB, {
			userId: user.stableUserId,
			// stableUserId is always an org id, so the plan resolves from its row.
			email: null,
		})
		const [snapshot, stop] = await Promise.all([
			readEntitlementUsageSnapshot({
				db: env.APP_DB,
				env,
				usageUserId: user.stableUserId,
				entitlement,
				scheduledJobCount,
				now,
			}).catch((error: unknown) => {
				reportHandledError('collect-entitlement-caps-read', error)
				return null
			}),
			readPastIncludeStop({
				db: env.APP_DB,
				userId: user.stableUserId,
				entitlement,
				now,
			}).catch((error: unknown) => {
				reportHandledError('collect-past-include-stop-read', error)
				return null
			}),
		])
		const caps: WaitingSignals['entitlementCaps'] = (snapshot?.resources ?? [])
			.filter(
				(row) =>
					(row.percentOfLimit != null &&
						row.percentOfLimit >= 1 &&
						row.limit > 0) ||
					(row.week != null &&
						row.week.percentOfLimit != null &&
						row.week.percentOfLimit >= 1 &&
						row.week.limit > 0),
			)
			.map((row) => ({
				resource: row.resource,
				label: row.label,
			}))
		if (
			stop &&
			packageAppUsageReachesBreakerThreshold(env, stop) &&
			(await hasSavedPackageApp(env.APP_DB, user.stableUserId))
		) {
			caps.push({
				resource: stop.resource,
				label: computeOverageWarningResourceLabels[stop.resource],
				appsPaused: true,
			})
		}
		return caps
	} catch (error) {
		reportHandledError('collect-entitlement-caps-read', error)
		return []
	}
}
