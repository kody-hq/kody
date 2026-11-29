import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import {
	listNoticesForViewer,
	noticePayload,
} from '#worker/execution-contexts/notices.ts'
import {
	ownerIdFromStored,
	personalOrgId,
	type OwnerId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	deriveOnboardingChecklist,
	readOnboardingChecklistDismissed,
} from '#mcp/onboarding-checklist.ts'
import { listMemoriesByUserId } from '#mcp/memory/repo.ts'
import { listSecrets } from '#mcp/secrets/service.ts'
import { getCachedMcpClientHubServers } from '#worker/mcp-client/hub-client.ts'
import type { McpClientHubSnapshot } from '#worker/mcp-client/types.ts'
import { listMcpServerSettings } from '#worker/mcp-client/settings-service.ts'
import { loadInboundMcpConnectionState } from '#worker/connected-mcp-agents.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import type { OAuthGrantListHelpers } from '#worker/oauth-grants.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import { readEntitlementUsageSnapshot } from '#worker/entitlements/usage-snapshot.ts'
import { getUserEntitlement } from '#worker/entitlements/service.ts'
import { isSavedPackageLocked } from '#worker/package-registry/package-publish-lock.ts'
import { listHeldForApprovalPackages } from '#worker/package-capabilities/held-for-approval.ts'
import { loadPackageAppRunsAs } from '#worker/package-runtime/package-app-authority.ts'
import { listJoinedIntegrations } from '#worker/integrations/service.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { listEnablementsForOrg } from '#worker/enablements/repo.ts'
import type { EnablementRecord } from '#worker/enablements/types.ts'
import { readOfficialDiscordMembershipForUser } from '#worker/discord/guild-membership.ts'
import { summarizeRunRecords } from '#worker/run-records/service.ts'
import { accountActivitySummaryWindowMs } from '#universal/account-activity-filters.ts'
import {
	buildWaitingItems,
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
}

type WaitingEnv = Env & {
	OAUTH_PROVIDER?: OAuthGrantListHelpers
}

/**
 * Current-state waiting queue for one signed-in user. Every probe fails open
 * so a storage blip cannot hide the page or invent another user's items.
 */
export const deriveWaitingItems = Effect.fn('waiting.deriveWaitingItems')(
	function* (input: {
		env: WaitingEnv
		user: DeriveWaitingUser
		orgSlug: string
		now?: Date
		waitUntil?: (promise: Promise<unknown>) => void
	}) {
		const signals = yield* collectWaitingSignals(input)
		return buildWaitingItems(signals, input.orgSlug)
	},
)

/**
 * Same queue as `deriveWaitingItems`, for an MCP caller: the person's queue in
 * the org their connection is bound to (their personal org when unbound).
 * Fail-open: missing user or a probe blip returns no items.
 */
export const deriveWaitingItemsForStableUser = Effect.fn(
	'waiting.deriveWaitingItemsForStableUser',
)(function* (input: {
	env: WaitingEnv
	personId: PersonId
	orgId?: OwnerId | null
	email: string
	now?: Date
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	return yield* Effect.gen(function* () {
		const userRow = yield* d1('waiting.loadStableUser', () =>
			input.env.APP_DB.prepare(
				`SELECT id, username, email_verified_at FROM users WHERE stable_user_id = ? ${andLiveDeletedAtSql()} LIMIT 1`,
			)
				.bind(input.personId)
				.first<{
					id: number
					username: string
					email_verified_at: string | null
				}>(),
		)
		if (!userRow) return [] as Array<WaitingItem>
		// person-keyed (not personal org): agent OAuth grants and similar
		const actorStableUserId = personalOrgId(input.personId)
		const orgId =
			input.orgId ??
			(yield* legacy('orgs.loadPersonalOrgIdForPerson', () =>
				loadPersonalOrgIdForPerson(input.env.APP_DB, input.personId),
			))
		const orgSlug = yield* legacy('orgs.getOrgById', () =>
			getOrgById(input.env.APP_DB, orgId),
		).pipe(
			Effect.map((org) => org?.slug?.trim() || userRow.username?.trim() || ''),
			// Test doubles that do not model orgs keep the username slug.
			Effect.catch(() => Effect.succeed(userRow.username?.trim() ?? '')),
		)
		return yield* deriveWaitingItems({
			env: input.env,
			user: {
				userId: userRow.id,
				stableUserId: orgId,
				actorStableUserId,
				personId: input.personId,
				email: input.email,
				username: userRow.username,
				emailVerified: Boolean(userRow.email_verified_at),
			},
			orgSlug,
			now: input.now,
			waitUntil: input.waitUntil,
		})
	}).pipe(Effect.catch(() => Effect.succeed([] as Array<WaitingItem>)))
})

export const collectWaitingSignals = Effect.fn('waiting.collectWaitingSignals')(
	function* (input: {
		env: WaitingEnv
		user: DeriveWaitingUser
		now?: Date
		waitUntil?: (promise: Promise<unknown>) => void
	}) {
		const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
		const { env, user } = input

		const packagesAndDependents = Effect.gen(function* () {
			const packagesProbe = yield* probe(
				legacy('package-registry.listSavedPackagesByUserId', () =>
					listSavedPackagesByUserId(env.APP_DB, {
						userId: user.stableUserId,
					}),
				),
			)
			const pkgs = packagesProbe.ok ? packagesProbe.value : []
			const [heldPublishesProbe, appsWithoutRunsAsProbe, appCallsDeniedProbe] =
				yield* Effect.all(
					[
						probe(
							legacy('package-capabilities.listHeldForApprovalPackages', () =>
								listHeldForApprovalPackages(env.APP_DB, pkgs),
							),
						),
						probe(
							appsWithoutRunsAs(env, user.stableUserId, user.personId, pkgs),
						),
						probe(
							appCallsDenied(
								env,
								user.stableUserId,
								user.personId,
								pkgs,
								now.getTime(),
							),
						),
					],
					{ concurrency: 'unbounded' },
				)
			return {
				packagesProbe,
				heldPublishesProbe,
				appsWithoutRunsAsProbe,
				appCallsDeniedProbe,
			}
		})

		const [
			onboardingDismissed,
			hasMcpClient,
			mcpServers,
			integrationsProbe,
			secretsProbe,
			packageSignals,
			pendingEmailChange,
			errorRate,
			entitlementCaps,
			activationStamps,
			firstMemory,
			firstJob,
			discordJoined,
			enablementsProbe,
			contextNoticesProbe,
			sessionAnalyticsChoice,
		] = yield* Effect.all(
			[
				legacy('onboarding.readOnboardingChecklistDismissed', () =>
					readOnboardingChecklistDismissed({
						env,
						personId: user.actorStableUserId ?? user.stableUserId,
					}),
				).pipe(Effect.catch(() => Effect.succeed(true))),
				userHasMcpOAuthGrants(env, user.actorStableUserId ?? user.stableUserId),
				collectMcpServerSignals(env, user.stableUserId, input.waitUntil),
				probe(
					legacy('integrations.listJoinedIntegrations', () =>
						listJoinedIntegrations({ env, userId: user.stableUserId }),
					),
				),
				probe(
					listSecrets({
						env,
						userId: user.stableUserId,
						scope: 'user',
					}),
				),
				packagesAndDependents,
				collectPendingEmailChange(env, user.userId, now),
				collectErrorRate(env, user.stableUserId, now),
				collectEntitlementCaps(env, user, now),
				probeActivationStamps(
					env.APP_DB,
					user.actorStableUserId ?? user.stableUserId,
				),
				probeHasMemory(env.APP_DB, user.stableUserId),
				probeHasJob(env, user.stableUserId),
				legacy('discord.readOfficialDiscordMembershipForUser', () =>
					readOfficialDiscordMembershipForUser({
						env,
						userId: user.userId,
					}),
				),
				// The viewer's own enablements in this org, never another member's.
				probe(
					legacy('enablements.listEnablementsForOrg', () =>
						listEnablementsForOrg({
							db: env.APP_DB,
							orgId: user.stableUserId,
							enablerUserId: user.actorStableUserId ?? user.stableUserId,
						}),
					),
				),
				probe(
					legacy('execution-contexts.listNoticesForViewer', () =>
						listNoticesForViewer(env.APP_DB, {
							userId: user.actorStableUserId ?? user.stableUserId,
							orgId: user.stableUserId,
						}),
					),
				),
				collectSessionAnalyticsChoice(env.APP_DB, user),
			],
			{ concurrency: 'unbounded' },
		)

		const {
			packagesProbe,
			heldPublishesProbe,
			appsWithoutRunsAsProbe,
			appCallsDeniedProbe,
		} = packageSignals

		// A failed package probe leaves both inputs unknown so the checklist
		// re-derives them itself.
		const checklist = yield* legacy(
			'onboarding.deriveOnboardingChecklist',
			() =>
				deriveOnboardingChecklist({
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
				}),
		).pipe(
			Effect.catch(() =>
				Effect.succeed({
					items: [] as Awaited<
						ReturnType<typeof deriveOnboardingChecklist>
					>['items'],
					complete: true,
				}),
			),
		)

		return {
			username: user.username,
			emailVerified: user.emailVerified,
			onboardingDismissed: onboardingDismissed || checklist.complete,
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
			lockedPackages: packagesProbe.ok
				? lockedSavedPackages(packagesProbe.value)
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
			errorRate,
			entitlementCaps,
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
				job: firstJob,
				integration: integrationsProbe.ok
					? integrationsProbe.value.length > 0
					: null,
				secret: secretsProbe.ok
					? secretsProbe.value.some((secret) => !secret.disconnected)
					: null,
				discord: discordJoined,
			}),
		} satisfies WaitingSignals
	},
)

/**
 * The org has not answered the session analytics question and the viewer is
 * an Owner or Admin, the roles that can answer it. Fails closed to no item.
 */
const collectSessionAnalyticsChoice = Effect.fn(
	'waiting.collectSessionAnalyticsChoice',
)(function* (db: D1Database, user: DeriveWaitingUser) {
	return yield* d1('waiting.collectSessionAnalyticsChoice', () =>
		db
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
			.first<{ display_name: string | null; slug: string }>(),
	).pipe(
		Effect.map((row) =>
			row ? { orgName: row.display_name?.trim() || row.slug } : null,
		),
		Effect.catch(() => Effect.succeed(null)),
	)
})

type Probe<T> = { ok: true; value: T } | { ok: false }

function probe<T, E>(effect: Effect.Effect<T, E>): Effect.Effect<Probe<T>> {
	return effect.pipe(
		Effect.map((value): Probe<T> => ({ ok: true, value })),
		Effect.catch(() => Effect.succeed<Probe<T>>({ ok: false })),
	)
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
const userHasMcpOAuthGrants = Effect.fn('waiting.userHasMcpOAuthGrants')(
	function* (env: WaitingEnv, stableUserId: OwnerId) {
		return yield* Effect.gen(function* () {
			const helpers = yield* legacy('oauth.resolveOAuthHelpers', () =>
				resolveOAuthHelpers<OAuthGrantListHelpers>(env),
			)
			if (!helpers) return false
			const inbound = yield* legacy(
				'connected-mcp-agents.loadInboundMcpConnectionState',
				() => loadInboundMcpConnectionState(helpers, stableUserId),
			)
			return inbound.uniqueClientCount > 0
		}).pipe(Effect.catch(() => Effect.succeed(false)))
	},
)

const collectMcpServerSignals = Effect.fn('waiting.collectMcpServerSignals')(
	function* (
		env: Env,
		userId: OwnerId,
		waitUntil?: (promise: Promise<unknown>) => void,
	) {
		const settings = yield* legacy('mcp-client.listMcpServerSettings', () =>
			listMcpServerSettings({ env, userId }),
		).pipe(
			Effect.catch(() =>
				Effect.succeed([] as Awaited<ReturnType<typeof listMcpServerSettings>>),
			),
		)
		const enabled = settings.filter((server) => server.enabled)
		if (enabled.length === 0) return [] as Array<WaitingMcpServerSignal>

		const snapshot = yield* legacy(
			'mcp-client.getCachedMcpClientHubServers',
			() =>
				getCachedMcpClientHubServers({
					env,
					userId,
					waitUntil,
				}),
		).pipe(
			Effect.map((s): Pick<McpClientHubSnapshot, 'servers'> | null => s),
			// A hub blip must not invent reconnect cards for every enabled server.
			Effect.catch(() => Effect.succeed(null)),
		)
		if (!snapshot) return [] as Array<WaitingMcpServerSignal>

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
	},
)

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
	secrets: Effect.Success<ReturnType<typeof listSecrets>>,
): Array<WaitingExpiredSecretSignal> {
	return secrets
		.filter((secret) => secret.ttlMs != null && secret.ttlMs <= 0)
		.map((secret) => ({ name: secret.name }))
}

/** Owners only: they can fix it and can read every package in the org. */
const appsWithoutRunsAs = Effect.fn('waiting.appsWithoutRunsAs')(function* (
	env: WaitingEnv,
	orgId: string,
	personId: string,
	packages: Awaited<ReturnType<typeof listSavedPackagesByUserId>>,
) {
	const apps = packages.filter((pkg) => pkg.hasApp)
	if (apps.length === 0) return []
	const binding = yield* legacy('orgs.loadOrgBindingForOrg', () =>
		loadOrgBindingForOrg(env.APP_DB, personId, orgId),
	).pipe(
		Effect.catch((error) => {
			console.warn(
				'waiting: could not read the org role, so app-runs-as items are omitted',
				error,
			)
			return Effect.succeed(null)
		}),
	)
	if (binding?.role !== 'owner') return []
	const resolved = yield* Effect.forEach(
		apps,
		(pkg) =>
			legacy('package-runtime.loadPackageAppRunsAs', () =>
				loadPackageAppRunsAs({
					env,
					scope: { orgId: ownerIdFromStored(orgId), packageId: pkg.id },
				}),
			).pipe(
				Effect.catch((error) => {
					console.warn(
						'waiting: could not read who an app runs as, so its app-runs-as item is omitted',
						error,
					)
					return Effect.succeed(null)
				}),
				Effect.map((runsAs) => ({ pkg, runsAs })),
			),
		{ concurrency: 'unbounded' },
	)
	return resolved.flatMap(({ pkg, runsAs }) =>
		runsAs?.status === 'unavailable'
			? [{ id: pkg.id, name: pkg.name, message: runsAs.message }]
			: [],
	)
})

const appCallDeniedWindowDays = 7

/**
 * Owners only: calls an app's hidden publisher profile was denied in the last
 * week that its grants have not been set again since (ADR 0104).
 */
const appCallsDenied = Effect.fn('waiting.appCallsDenied')(function* (
	env: WaitingEnv,
	orgId: string,
	personId: string,
	packages: Awaited<ReturnType<typeof listSavedPackagesByUserId>>,
	now: number,
) {
	const apps = new Map(
		packages.filter((pkg) => pkg.hasApp).map((pkg) => [pkg.id, pkg]),
	)
	if (apps.size === 0) return []
	const binding = yield* legacy('orgs.loadOrgBindingForOrg', () =>
		loadOrgBindingForOrg(env.APP_DB, personId, orgId),
	)
	if (binding?.role !== 'owner') return []
	const since = new Date(now - appCallDeniedWindowDays * 86_400_000)
		.toISOString()
		.slice(0, 10)
	const { results } = yield* d1('waiting.appCallsDenied', () =>
		env.APP_DB.prepare(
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
			.all<{ package_id: string; call_name: string }>(),
	)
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
})

function lockedSavedPackages(
	packages: Awaited<ReturnType<typeof listSavedPackagesByUserId>>,
) {
	return packages
		.filter((pkg) => isSavedPackageLocked(pkg.lockedAt))
		.map((pkg) => ({
			id: pkg.id,
			name: pkg.name,
			kodyId: pkg.kodyId,
		}))
}

type ActivationStampRow = {
	first_search_at: string | null
	first_execute_at: string | null
	first_saved_package_at: string | null
}

/** `null` (missing row or read failure) means every stamp is unknown. */
const probeActivationStamps = Effect.fn('waiting.probeActivationStamps')(
	function* (db: D1Database, userId: OwnerId) {
		return yield* d1('waiting.probeActivationStamps', () =>
			db
				.prepare(
					`SELECT first_search_at, first_execute_at, first_saved_package_at
				 FROM users
				 WHERE stable_user_id = ?
				 ${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(userId)
				.first<ActivationStampRow>(),
		).pipe(Effect.catch(() => Effect.succeed(null)))
	},
)

function activationStamp(
	row: ActivationStampRow | null,
	column: keyof ActivationStampRow,
) {
	return row ? Boolean(row[column]) : null
}

const probeHasMemory = Effect.fn('waiting.probeHasMemory')(function* (
	db: D1Database,
	userId: OwnerId,
) {
	return yield* listMemoriesByUserId(db, userId, { limit: 1 }).pipe(
		Effect.map((rows) => rows.length > 0),
		Effect.catch(() => Effect.succeed(null)),
	)
})

const probeHasJob = Effect.fn('waiting.probeHasJob')(function* (
	env: WaitingEnv,
	userId: OwnerId,
) {
	return yield* legacy('jobs.countJobsForUser', () =>
		jobsData(env).countJobsForUser({ userId }),
	).pipe(
		Effect.map((count) => count > 0),
		Effect.catch(() => Effect.succeed(null)),
	)
})

const collectPendingEmailChange = Effect.fn(
	'waiting.collectPendingEmailChange',
)(function* (env: Env, userId: number, now: Date) {
	return yield* d1('waiting.collectPendingEmailChange', () =>
		env.APP_DB.prepare(
			`SELECT new_email, expires_at
			 FROM pending_email_changes
			 WHERE user_id = ?
			 ORDER BY expires_at DESC
			 LIMIT 1`,
		)
			.bind(userId)
			.first<{ new_email: string; expires_at: number }>(),
	).pipe(
		Effect.map((row) => {
			if (!row || !isUnexpiredEpochMs(Number(row.expires_at), now)) {
				return null
			}
			const email = row.new_email?.trim()
			return email ? email : null
		}),
		Effect.catch(() => Effect.succeed(null)),
	)
})

const collectErrorRate = Effect.fn('waiting.collectErrorRate')(function* (
	env: Env,
	userId: OwnerId,
	now: Date,
) {
	// Count open (untriaged) Activity errors in the same 7-day window as
	// `/account/activity`. Monthly usage_rollups never drop when the user
	// ignores or resolves a run, so they cannot be the Waiting gate.
	return yield* legacy('run-records.summarizeRunRecords', () =>
		summarizeRunRecords({
			env,
			userId,
			since: new Date(
				now.getTime() - accountActivitySummaryWindowMs,
			).toISOString(),
		}),
	).pipe(
		Effect.map((summary) => ({
			errorCount: summary.errors,
			eventCount: summary.total,
		})),
		Effect.catch(() => Effect.succeed(null)),
	)
})

const collectEntitlementCaps = Effect.fn('waiting.collectEntitlementCaps')(
	function* (env: Env, user: DeriveWaitingUser, now: Date) {
		return yield* Effect.gen(function* () {
			const entitlement = yield* legacy('entitlements.getUserEntitlement', () =>
				getUserEntitlement(env.APP_DB, {
					userId: user.stableUserId,
					// stableUserId is always an org id, so the plan resolves from its row.
					email: null,
				}),
			)
			const snapshot = yield* legacy(
				'entitlements.readEntitlementUsageSnapshot',
				() =>
					readEntitlementUsageSnapshot({
						db: env.APP_DB,
						env,
						usageUserId: user.stableUserId,
						entitlement,
						now,
					}),
			)
			return snapshot.resources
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
		}).pipe(Effect.catch(() => Effect.succeed([])))
	},
)
