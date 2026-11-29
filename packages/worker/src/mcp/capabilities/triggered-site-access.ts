import * as Cause from 'effect/Cause'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { auditDatabaseFromEnv, logAuditEvent } from '#worker/audit-log.ts'
import type { NonInteractiveTrigger } from '#worker/authorization/authorize.ts'
import { getActiveStableUserRolesAndPermissions } from '#worker/identity/permissions-db.ts'
import {
	type RoleName,
	roleNames,
	userHasPermission,
	userHasRole,
} from '#universal/permissions.ts'
import {
	type McpAuthDenialReason,
	recordMcpAuthDenial,
} from '#mcp/auth-audit.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import type { Capability } from './types.ts'

type SiteAccessRequirement = Pick<
	Capability,
	'name' | 'requiredRole' | 'requiredPermission'
>

/**
 * Who a deferred site-admin check and audit row name. Enablement-backed
 * triggers reuse {@link NonInteractiveTrigger}; background `jobRunNow` (live
 * person credential, org MCP user) is `run-now`.
 */
export type SiteAccessActorTrigger =
	| NonInteractiveTrigger
	| { type: 'run-now'; credentialId: string | null }

/** Site-admin capabilities: a site role or permission gates them. */
export function requiresSiteAccess(capability: SiteAccessRequirement): boolean {
	return Boolean(capability.requiredRole || capability.requiredPermission)
}

/**
 * A site-admin capability called from a run whose MCP user is not the acting
 * person (team-org schedule/webhook/email, or team-org `jobRunNow`) acts for
 * `request.actor`. That person must hold the role or permission in D1 right
 * now: the caller's roles are cached and belong to the org's identity, not
 * the enabler or clicker.
 */
/**
 * A package app's site-admin call refused: its profile lacks the site role or
 * its publisher no longer holds it live. The owner gets a waiting item.
 */
export class PackageAppSiteAccessDeniedError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'PackageAppSiteAccessDeniedError'
	}
}

export const assertTriggeredRunCanAccessSiteCapability = Effect.fn(
	'triggeredSiteAccess.assertTriggeredRunCanAccessSiteCapability',
)(function* (input: {
	env: Env
	callerContext: McpCallerContext
	capability: SiteAccessRequirement
	trigger: SiteAccessActorTrigger
}) {
	const { capability, trigger } = input
	const actor = input.callerContext.request?.actor
	const access = actor
		? yield* legacy('getActiveStableUserRolesAndPermissions', () =>
				getActiveStableUserRolesAndPermissions(
					input.env.APP_DB,
					String(actor.userId),
				),
			)
		: null
	const denial =
		describeDenial(access, capability, trigger) ??
		(trigger.type === 'package-app'
			? yield* describeProfileSiteRoleDenial(
					input.env,
					input.callerContext,
					capability,
				)
			: null)
	if (!denial) return
	yield* legacy('recordMcpAuthDenial', () =>
		recordMcpAuthDenial({
			db: auditDatabaseFromEnv(input.env),
			action: 'mcp_capability_denied',
			reason: denial.reason,
			email: input.callerContext.user?.email,
			path: capability.name,
		}),
	)
	if (trigger.type === 'package-app') {
		return yield* Effect.fail(
			new PackageAppSiteAccessDeniedError(denial.message),
		)
	}
	return yield* Effect.fail(new Error(denial.message))
})

function describeDenial(
	access: Awaited<ReturnType<typeof getActiveStableUserRolesAndPermissions>>,
	capability: SiteAccessRequirement,
	trigger: SiteAccessActorTrigger,
): { reason: McpAuthDenialReason; message: string } | null {
	const run =
		trigger.type === 'run-now' ? 'This run-now' : `This ${trigger.type} run`
	if (!access) {
		return {
			reason: 'no_user',
			message: `${run} acts for no active person, so it cannot call site-admin capability "${capability.name}".`,
		}
	}
	if (
		capability.requiredRole &&
		!userHasRole(access, capability.requiredRole)
	) {
		return {
			reason: 'role',
			message: `${run} acts for a person who lacks required role "${capability.requiredRole}" for capability "${capability.name}".`,
		}
	}
	if (
		capability.requiredPermission &&
		!userHasPermission(access, capability.requiredPermission)
	) {
		return {
			reason: 'permission',
			message: `${run} acts for a person who lacks required permission "${capability.requiredPermission}" for capability "${capability.name}".`,
		}
	}
	return null
}

/**
 * A package app's profile carries the site role the app version needs as its
 * site-role grant; without it the app cannot use a site-admin capability even
 * while its publisher holds the role.
 */
const describeProfileSiteRoleDenial = Effect.fn(
	'triggeredSiteAccess.describeProfileSiteRoleDenial',
)(function* (
	env: Env,
	callerContext: McpCallerContext,
	capability: SiteAccessRequirement,
) {
	const profileId = callerContext.profileId
	const orgId = callerContext.orgBinding?.org.id
	const row =
		profileId && orgId
			? yield* outbound(
					'triggeredSiteAccess.readProfileSiteRole',
					() =>
						env.APP_DB.prepare(
							`SELECT site_role FROM profiles
					 WHERE id = ? AND org_id = ? AND package_app_id IS NOT NULL
					   AND revoked_at IS NULL`,
						)
							.bind(profileId, orgId)
							.first<{ site_role: string | null }>(),
					{ timeout: Duration.infinity },
				).pipe(Effect.mapError(outboundCause))
			: null
	const siteRole = row?.site_role
	if (
		siteRole &&
		roleNames.includes(siteRole as RoleName) &&
		(!capability.requiredRole ||
			userHasRole({ roles: [siteRole as RoleName] }, capability.requiredRole))
	) {
		return null
	}
	return {
		reason: 'role' as const,
		message: `This app was not granted the "${capability.requiredRole ?? 'site'}" site role it needs for capability "${capability.name}". Its publisher must publish it again while holding that role.`,
	}
})

/**
 * Email for the deferred site-admin wrapper audit row. Team-org background
 * callers have an empty org email; prefer that when set, otherwise the
 * actor's live users.email so email-hash filters find the clicker/enabler.
 */
const resolveTriggeredSiteAuditEmail = Effect.fn(
	'triggeredSiteAccess.resolveTriggeredSiteAuditEmail',
)(function* (env: Env, callerContext: McpCallerContext) {
	const callerEmail = callerContext.user?.email?.trim()
	if (callerEmail) return callerEmail
	const actorId = callerContext.request?.actor?.userId
	if (!actorId || !env.APP_DB) return undefined
	const row = yield* outbound(
		'triggeredSiteAccess.readAuditEmail',
		() =>
			env.APP_DB.prepare(
				`SELECT email FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
			)
				.bind(String(actorId))
				.first<{ email: string }>(),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	const actorEmail = row?.email?.trim()
	return actorEmail || undefined
})

/**
 * Run a site-admin capability called from a deferred actor-gated run and
 * record one `admin` audit row naming the trigger. `run` covers input
 * validation through output validation; the row's result says whether it
 * returned or threw. A capability that reports a failure in its returned
 * result records that verdict in its own audit row.
 */
export const auditTriggeredSiteCapabilityCall = Effect.fn(
	'triggeredSiteAccess.auditTriggeredSiteCapabilityCall',
)(function* <TResult>(
	input: {
		env: Env
		callerContext: McpCallerContext
		capabilityName: string
		trigger: SiteAccessActorTrigger
	},
	run: () => Effect.Effect<TResult, unknown>,
) {
	const { callerContext, trigger } = input
	const reason = [
		`trigger=${trigger.type}`,
		`trigger_id=${trigger.credentialId ?? ''}`,
		`actor=${callerContext.request?.actor?.userId ?? ''}`,
		`package_id=${callerContext.storageContext?.packageId ?? ''}`,
	].join(';')
	const email = yield* resolveTriggeredSiteAuditEmail(input.env, callerContext)
	const audit = (result: 'success' | 'failure', detail?: string) =>
		legacy('logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(input.env),
				category: 'admin',
				action: input.capabilityName,
				result,
				email,
				path: '/mcp',
				reason: detail ? `${reason};error=${detail}` : reason,
			}),
		)
	return yield* Effect.suspend(run).pipe(
		Effect.tap(() => audit('success')),
		Effect.catchCause((cause) => {
			if (Cause.hasInterrupts(cause)) return Effect.failCause(cause)
			const error = Cause.squash(cause)
			const message = error instanceof Error ? error.message.trim() : ''
			return audit('failure', message.slice(0, 200) || 'unknown_error').pipe(
				Effect.andThen(Effect.fail(error)),
			)
		}),
	)
})
