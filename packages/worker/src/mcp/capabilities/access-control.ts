import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import { outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { filesWorkspaceOverride } from '#worker/files/feature.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { auditDatabaseFromEnv } from '#worker/audit-log.ts'
import {
	nonInteractiveTriggerOf,
	type NonInteractiveTriggerType,
} from '#worker/authorization/authorize.ts'
import {
	type PermissionString,
	type RoleName,
	userHasPermission,
	userHasRole,
} from '#universal/permissions.ts'
import { recordFeatureFlagExposures } from '#worker/feature-flags/exposure.ts'
import {
	type FeatureFlagKey,
	featureFlagKeys,
} from '#universal/feature-flags/registry.ts'
import {
	getFeatureFlagEvaluationsForUser,
	type FeatureFlagEvaluation,
} from '#worker/feature-flags/service.ts'
import { createCapabilityCache } from './capability-cache.ts'
import {
	type McpAuthDenialReason,
	recordMcpAuthDenial,
} from '#mcp/auth-audit.ts'
import type { BuiltCapabilityRegistry } from './build-capability-registry.ts'
import {
	requiresSiteAccess,
	type SiteAccessActorTrigger,
} from './triggered-site-access.ts'
import type { Capability, CapabilitySpec } from './types.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	classifyRetryableD1Error,
	isRetryableD1StorageUnavailabilityError,
	readD1RetryAttempts,
	runD1WithRetry,
	transientDatabaseUnavailableMessage,
} from '#worker/d1-retry.ts'
import { captureInfraHiccup } from '#worker/infra-hiccup-sentry.ts'

type CapabilityAccessRequirement = Pick<
	Capability | CapabilitySpec,
	'name' | 'requiredRole' | 'requiredPermission' | 'featureFlag'
>

export type CallerFeatureFlags = Readonly<Record<FeatureFlagKey, boolean>>

type McpUserAccessContext = {
	roles?: Array<string>
	permissions?: Array<string>
} | null

function getUserAccessContext(callerContext: McpCallerContext) {
	return callerContext.user ?? null
}

function hasRequiredRole(user: McpUserAccessContext, role: RoleName) {
	return userHasRole({ roles: (user?.roles ?? []) as Array<RoleName> }, role)
}

export function callerHasRole(
	callerContext: McpCallerContext,
	role: RoleName,
): boolean {
	return hasRequiredRole(getUserAccessContext(callerContext), role)
}

function hasRequiredPermission(
	user: McpUserAccessContext,
	permission: PermissionString,
) {
	return userHasPermission(
		{ permissions: (user?.permissions ?? []) as Array<PermissionString> },
		permission,
	)
}

function disabledFeatureFlags(): CallerFeatureFlags {
	return Object.fromEntries(
		featureFlagKeys.map((key) => [key, false]),
	) as Record<FeatureFlagKey, boolean>
}

type CallerFeatureFlagResolution =
	| {
			status: 'ok'
			stableUserId: string
			evaluations: Record<FeatureFlagKey, FeatureFlagEvaluation>
	  }
	| { status: 'anonymous' | 'unresolved' }
	| { status: 'failed'; cause: unknown }

/**
 * Cross-request evaluation cache for stateless `/mcp` (a new caller context
 * every HTTP request). Long enough to cover a burst of tools/call round
 * trips, short enough that a kill switch lands on the next requests after
 * this window. Failures are not cached.
 */
export const callerFeatureFlagEvaluationTtlMs = 15_000

const callerFeatureFlagEvaluationCaches = new WeakMap<
	D1Database,
	ReturnType<typeof createCapabilityCache<CallerFeatureFlagResolution, unknown>>
>()

function callerFeatureFlagEvaluationCache(db: D1Database) {
	let cache = callerFeatureFlagEvaluationCaches.get(db)
	if (!cache) {
		cache = createCapabilityCache<CallerFeatureFlagResolution, unknown>(
			callerFeatureFlagEvaluationTtlMs,
			500,
		)
		callerFeatureFlagEvaluationCaches.set(db, cache)
	}
	return cache
}

const callerFeatureFlagResolutions = new WeakMap<
	McpCallerContext,
	Effect.Effect<CallerFeatureFlagResolution>
>()

const callerFeatureFlagMaps = new WeakMap<
	McpCallerContext,
	Effect.Effect<CallerFeatureFlags>
>()

class UnresolvedFeatureFlagUser extends Error {
	constructor() {
		super('feature flag user is unresolved')
		this.name = 'UnresolvedFeatureFlagUser'
	}
}

/**
 * A couple of jittered attempts for the caller flag reads. One overloaded D1
 * read would otherwise refuse the whole execute call (KODY-FV, KODY-FW).
 */
const callerFeatureFlagReadRetry = {
	maxAttempts: 3,
	baseDelayMs: 100,
	jitter: true,
} as const

const exhaustedFeatureFlagReads = new WeakSet<object>()

const loadFreshCallerFeatureFlagResolution = Effect.fn(
	'accessControl.loadFreshCallerFeatureFlagResolution',
)(function* (env: Env, stableUserId: string, orgId: string | null) {
	const row = yield* runD1WithRetry(
		() =>
			env.APP_DB.prepare(
				`SELECT id FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
			)
				.bind(stableUserId)
				.first<{ id: number }>(),
		callerFeatureFlagReadRetry,
	)
	const userId = row?.id ?? null
	// Do not cache this. A users row can appear in the same TTL window.
	if (userId === null)
		return yield* Effect.fail(new UnresolvedFeatureFlagUser())
	const evaluations = yield* getFeatureFlagEvaluationsForUser(
		env.APP_DB,
		userId,
		orgId ? { orgId } : null,
	).pipe(
		Effect.retry({
			schedule: Schedule.exponential(
				`${callerFeatureFlagReadRetry.baseDelayMs} millis`,
			).pipe(Schedule.jittered),
			times: callerFeatureFlagReadRetry.maxAttempts - 1,
			while: isRetryableD1StorageUnavailabilityError,
		}),
		Effect.mapError(outboundCause),
		Effect.tapError((cause) =>
			Effect.sync(() => {
				if (
					typeof cause === 'object' &&
					cause !== null &&
					isRetryableD1StorageUnavailabilityError(cause)
				) {
					exhaustedFeatureFlagReads.add(cause)
				}
			}),
		),
	)
	yield* recordFeatureFlagExposures(env, {
		stableUserId,
		evaluations,
	})
	return {
		status: 'ok',
		stableUserId,
		evaluations,
	} satisfies CallerFeatureFlagResolution
})

const loadCallerFeatureFlagResolution = Effect.fn(
	'accessControl.loadCallerFeatureFlagResolution',
)(function* (env: Env, callerContext: McpCallerContext) {
	const existing = callerFeatureFlagResolutions.get(callerContext)
	if (existing != null) return yield* existing
	const cached = yield* Effect.cached(
		Effect.gen(function* (): Effect.fn.Return<CallerFeatureFlagResolution> {
			if (!env.APP_DB) return { status: 'anonymous' }
			const stableUserId = callerContext.user?.userId?.trim()
			if (!stableUserId) return { status: 'anonymous' }
			// Org rows apply to the org the call runs in (the request
			// context org), so the same person can see different values in
			// different orgs and the cache is keyed by both.
			const orgId = callerContext.request?.org.id?.trim() || null
			return yield* callerFeatureFlagEvaluationCache(env.APP_DB)
				.getOrCreate(
					orgId ? `${stableUserId}\u0000${orgId}` : stableUserId,
					loadFreshCallerFeatureFlagResolution(env, stableUserId, orgId),
				)
				.pipe(
					Effect.catch((error) =>
						Effect.succeed<CallerFeatureFlagResolution>(
							error instanceof UnresolvedFeatureFlagUser
								? { status: 'unresolved' }
								: { status: 'failed', cause: error },
						),
					),
				)
		}),
	)
	callerFeatureFlagResolutions.set(callerContext, cached)
	return yield* cached
})

function flagsFromResolution(
	resolution: CallerFeatureFlagResolution,
): CallerFeatureFlags {
	if (resolution.status !== 'ok') return disabledFeatureFlags()
	return Object.fromEntries(
		featureFlagKeys.map((key) => [key, resolution.evaluations[key].enabled]),
	) as Record<FeatureFlagKey, boolean>
}

/**
 * Full flag evaluations (enabled + assignment source). Shares the caller
 * context and the short TTL cache with `resolveCallerFeatureFlags`, including
 * the exposure write when that cache entry is filled.
 */
export const resolveCallerFeatureFlagEvaluations = Effect.fn(
	'accessControl.resolveCallerFeatureFlagEvaluations',
)(function* (env: Env, callerContext: McpCallerContext) {
	const resolution = yield* loadCallerFeatureFlagResolution(env, callerContext)
	return resolution.status === 'ok' ? resolution.evaluations : null
})

/**
 * The error when this request's flag read threw (D1 or evaluation), else
 * null. Anonymous callers and unknown stable ids are fail-closed, not
 * failures. A failure must refuse execute before any worker loads.
 */
export const callerFeatureFlagEvaluationFailure = Effect.fn(
	'accessControl.callerFeatureFlagEvaluationFailure',
)(function* (env: Env, callerContext: McpCallerContext) {
	const resolution = yield* loadCallerFeatureFlagResolution(env, callerContext)
	return resolution.status === 'failed' ? { cause: resolution.cause } : null
})

/**
 * The error execute refuses with when the flag read failed. A D1 storage
 * unavailability cause (lock, export, network, overload, internal) reports
 * as a `d1_transient` infra hiccup and uses the shared "briefly unavailable"
 * message, which Sentry drops as a retryable D1 remap. Anything else,
 * including Durable Object resets, stays a generic, Sentry-visible failure.
 */
export function callerFeatureFlagEvaluationError(cause: unknown): Error {
	if (!isRetryableD1StorageUnavailabilityError(cause)) {
		return new Error('Feature flag evaluation failed', { cause })
	}
	captureInfraHiccup({
		kind: 'd1_transient',
		operation: 'mcp_execute_feature_flags',
		attempts:
			typeof cause === 'object' &&
			cause !== null &&
			exhaustedFeatureFlagReads.has(cause)
				? callerFeatureFlagReadRetry.maxAttempts
				: readD1RetryAttempts(cause),
		errorClass: classifyRetryableD1Error(cause) ?? 'unknown',
	})
	return new Error(transientDatabaseUnavailableMessage, { cause })
}

/**
 * Resolve the caller's evaluated feature-flag map. Call sites on the same
 * `McpCallerContext` share one read. Stateless `/mcp` builds a new context
 * per HTTP request, so evaluations are also cached per stable user id for
 * {@link callerFeatureFlagEvaluationTtlMs}. Exposures are written when that
 * cache entry is filled, not once per call site and not once per request
 * inside the window. Counts are lower than the old per-call-site writes and
 * are the accurate assignment record.
 *
 * Fail-closed rules: anonymous callers, authenticated callers whose stable
 * id cannot be resolved to a `users.id`, and evaluation failures get every
 * flag off. Failures are not cached, so the next request retries.
 */
export const resolveCallerFeatureFlags = Effect.fn(
	'accessControl.resolveCallerFeatureFlags',
)(function* (env: Env, callerContext: McpCallerContext) {
	const existing = callerFeatureFlagMaps.get(callerContext)
	if (existing != null) return yield* existing
	const cached = yield* Effect.cached(
		loadCallerFeatureFlagResolution(env, callerContext).pipe(
			Effect.map((resolution) => {
				const flags = flagsFromResolution(resolution)
				const override = filesWorkspaceOverride(env)
				return override !== undefined && callerContext.user
					? { ...flags, 'files-workspace': override }
					: flags
			}),
		),
	)
	callerFeatureFlagMaps.set(callerContext, cached)
	return yield* cached
})

/**
 * Whether site-admin role/permission checks should key on `request.actor`
 * (D1) instead of `callerContext.user.roles`.
 *
 * Enablement-backed runs (job, webhook, subscription, email) always defer:
 * the MCP user is the org's identity (`roles: ['user']`) and is not trusted
 * for site-admin. A package app acting as its profile defers too: the
 * publisher's live role plus the profile's site-role grant gate it. Other
 * package-app and unattended runs still fail closed on caller roles.
 *
 * Background `jobRunNow` inherits a live-person credential, so it is not a
 * non-interactive trigger, but the MCP user is still the org when the job
 * belongs to a team org. Defer whenever a background run's actor is a
 * different person from the MCP user so admin tools stay visible and the
 * actor D1 gate can run (#3541 follow-up).
 */
export function shouldDeferSiteAccessToActor(
	callerContext: McpCallerContext,
): boolean {
	const trigger = nonInteractiveTriggerOf(callerContext.request)
	if (trigger) {
		const type: NonInteractiveTriggerType = trigger.type
		switch (type) {
			case 'job':
			case 'webhook':
			case 'subscription':
			case 'email':
				return true
			// An app acting as its profile defers to its publisher's live role,
			// gated by the profile's site-role grant.
			case 'package-app':
				return Boolean(callerContext.profileId)
			case 'unattended':
				return false
			default: {
				const exhaustive: never = type
				throw new Error(
					`Unhandled non-interactive trigger: ${String(exhaustive)}`,
				)
			}
		}
	}
	if (callerContext.executionOrigin !== 'background') return false
	const actorId = callerContext.request?.actor?.userId
	const userId = callerContext.user?.userId
	if (!actorId || !userId) return false
	return String(actorId) !== String(userId)
}

/**
 * The actor-gate trigger when site-admin access defers to `request.actor`,
 * or null when the caller's roles are checked instead.
 */
export function siteAccessActorTriggerOf(
	callerContext: McpCallerContext,
): SiteAccessActorTrigger | null {
	if (!shouldDeferSiteAccessToActor(callerContext)) return null
	const trigger = nonInteractiveTriggerOf(callerContext.request)
	if (trigger) return trigger
	const request = callerContext.request
	if (!request?.actor) return null
	return {
		type: 'run-now',
		credentialId: request.credential.id,
	}
}

export function callerCanAccessCapability(
	callerContext: McpCallerContext,
	capability: CapabilityAccessRequirement,
	featureFlags?: CallerFeatureFlags | null,
) {
	const requiredRole = capability.requiredRole
	const requiredPermission = capability.requiredPermission
	const requiredFeatureFlag = capability.featureFlag
	if (!requiredRole && !requiredPermission && !requiredFeatureFlag) {
		return true
	}

	// Flag-gated capabilities also require an authenticated caller: flags are
	// evaluated per user, so there is no meaningful anonymous flag state.
	const user = getUserAccessContext(callerContext)
	if (!user) return false
	const deferSiteAccess =
		requiresSiteAccess(capability) &&
		shouldDeferSiteAccessToActor(callerContext)
	if (!deferSiteAccess) {
		if (requiredRole && !hasRequiredRole(user, requiredRole)) return false
		if (
			requiredPermission &&
			!hasRequiredPermission(user, requiredPermission)
		) {
			return false
		}
	}
	if (requiredFeatureFlag) {
		// Fail closed when the per-request flag map was not resolved.
		if (!featureFlags) return false
		if (featureFlags[requiredFeatureFlag] !== true) return false
	}
	return true
}

export const assertCallerCanAccessCapability = Effect.fn(
	'accessControl.assertCallerCanAccessCapability',
)(function* (
	callerContext: McpCallerContext,
	capability: CapabilityAccessRequirement,
	options: {
		featureFlags?: CallerFeatureFlags | null
		env?: Env
	} = {},
) {
	let featureFlags = options.featureFlags
	if (capability.featureFlag && featureFlags == null && options.env) {
		featureFlags = yield* resolveCallerFeatureFlags(options.env, callerContext)
	}

	if (callerCanAccessCapability(callerContext, capability, featureFlags)) {
		return
	}

	const user = getUserAccessContext(callerContext)
	const denial = describeCapabilityDenial(callerContext, user, capability)
	// A denial is the one signal we would have that a principal is walking the
	// capability surface, so it is recorded even though it is not an error.
	yield* recordMcpAuthDenial({
		db: options.env ? auditDatabaseFromEnv(options.env) : undefined,
		action: 'mcp_capability_denied',
		reason: denial.reason,
		email: callerContext.user?.email,
		path: capability.name,
	})
	return yield* Effect.fail(new Error(denial.message))
})

function describeCapabilityDenial(
	callerContext: McpCallerContext,
	user: ReturnType<typeof getUserAccessContext>,
	capability: CapabilityAccessRequirement,
): { reason: McpAuthDenialReason; message: string } {
	if (!user) {
		return {
			reason: 'no_user',
			message: `Authenticated MCP user is required to execute capability "${capability.name}".`,
		}
	}
	const deferSiteAccess =
		requiresSiteAccess(capability) &&
		shouldDeferSiteAccessToActor(callerContext)
	if (!deferSiteAccess) {
		if (
			capability.requiredRole &&
			!hasRequiredRole(user, capability.requiredRole)
		) {
			return {
				reason: 'role',
				message: `MCP user lacks required role "${capability.requiredRole}" for capability "${capability.name}".`,
			}
		}
		if (
			capability.requiredPermission &&
			!hasRequiredPermission(user, capability.requiredPermission)
		) {
			return {
				reason: 'permission',
				message: `MCP user lacks required permission "${capability.requiredPermission}" for capability "${capability.name}".`,
			}
		}
	}
	if (capability.featureFlag) {
		return {
			reason: 'feature_flag',
			message: `MCP user lacks required feature flag "${capability.featureFlag}" for capability "${capability.name}".`,
		}
	}
	return {
		reason: 'denied',
		message: `MCP user cannot access capability "${capability.name}".`,
	}
}

export function filterCapabilityRegistryForCaller(
	registry: BuiltCapabilityRegistry,
	callerContext: McpCallerContext,
	featureFlags?: CallerFeatureFlags | null,
): BuiltCapabilityRegistry {
	const capabilityList = registry.capabilityList.filter((capability) =>
		callerCanAccessCapability(callerContext, capability, featureFlags),
	)
	if (capabilityList.length === registry.capabilityList.length) {
		return registry
	}

	return projectCapabilityRegistry(registry, capabilityList)
}

/**
 * Discovery surfaces (search, metaListCapabilities) hide package-locked MCP
 * servers the caller cannot use. Runtime execute keeps those capabilities so
 * an approved package export imported into execute can still dispatch; call
 * time assertCanUseMcpServer enforces the grant.
 */
export function filterCapabilityRegistryMcpServersForCaller(
	registry: BuiltCapabilityRegistry,
	visibleServerIds: ReadonlySet<string>,
): BuiltCapabilityRegistry {
	// Discovery callers and tests sometimes pass a partial registry (specs
	// only). Without a capabilityList there is nothing to hide.
	if (!Array.isArray(registry.capabilityList)) {
		return registry
	}
	const capabilityList = registry.capabilityList.filter((capability) => {
		if (capability.source !== 'mcp-server' || !capability.mcpServer) {
			return true
		}
		return visibleServerIds.has(capability.mcpServer.serverId)
	})
	if (capabilityList.length === registry.capabilityList.length) {
		return registry
	}
	return projectCapabilityRegistry(registry, capabilityList)
}

function projectCapabilityRegistry(
	registry: BuiltCapabilityRegistry,
	capabilityList: Array<Capability>,
): BuiltCapabilityRegistry {
	const allowedNames = new Set(
		capabilityList.map((capability) => capability.name),
	)
	const allowedDomains = new Set(
		capabilityList.map((capability) => capability.domain),
	)
	const capabilityDomains = registry.capabilityDomains.filter((domain) =>
		allowedDomains.has(domain.name),
	)
	const capabilityDomainDescriptionsByName = Object.fromEntries(
		Object.entries(registry.capabilityDomainDescriptionsByName).filter(
			([name]) => allowedDomains.has(name),
		),
	) as BuiltCapabilityRegistry['capabilityDomainDescriptionsByName']
	const capabilityMap = Object.fromEntries(
		Object.entries(registry.capabilityMap).filter(([, capability]) =>
			allowedNames.has(capability.name),
		),
	) as BuiltCapabilityRegistry['capabilityMap']
	const capabilitySpecs = Object.fromEntries(
		Object.entries(registry.capabilitySpecs).filter(([name]) =>
			allowedNames.has(name),
		),
	) as BuiltCapabilityRegistry['capabilitySpecs']
	const capabilityToolDescriptors = Object.fromEntries(
		Object.entries(registry.capabilityToolDescriptors).filter(([name]) =>
			allowedNames.has(name),
		),
	) as BuiltCapabilityRegistry['capabilityToolDescriptors']
	const capabilityHandlers = Object.fromEntries(
		Object.entries(registry.capabilityHandlers).filter(([name]) =>
			allowedNames.has(name),
		),
	) as BuiltCapabilityRegistry['capabilityHandlers']

	return {
		capabilityList,
		capabilityDomains,
		capabilityDomainDescriptionsByName,
		capabilityMap,
		capabilitySpecs,
		capabilityToolDescriptors,
		capabilityHandlers,
	}
}
