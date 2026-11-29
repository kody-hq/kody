import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Duration from 'effect/Duration'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	authorize,
	loadResourceListScope,
	orgResource,
	type ResourceListScope,
} from '#worker/authorization/authorize.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	personalMemoryOwnerId,
	personalMemoryOwnerRequest,
} from '#mcp/memory/memory-owner.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { requireMcpRequest, requireMcpUser } from './require-user.ts'

export const memoryPersonalOnlyOrgPermission = 'none' as const

export const memoryRequiresPersonActorMessage =
	'Memory is personal-only and needs a person actor. Team-owned background jobs without an enablement actor cannot read or write personal memory.'

export type PersonalMemoryAuth = {
	userId: OwnerId
	request: RequestContext
	email: string
}

/**
 * Prefer the verified request actor (job enabler / OAuth person) over the MCP
 * user id. Team-owned background jobs use a synthetic MCP user whose id is the
 * team org; their actor is the enabling person.
 */
export function resolvePersonalMemoryPersonId(
	ctx: CapabilityContext,
): PersonId {
	const user = requireMcpUser(ctx.callerContext)
	const bound = requireMcpRequest(ctx.callerContext)
	if (bound.actor?.userId) return bound.actor.userId
	// Team synthetic background users reuse the org id and have no email
	// (`resolveBackgroundMcpUser`). Without an actor there is no person to own
	// personal memory.
	if (
		(bound.org.id as string) === (user.userId as string) &&
		user.email === ''
	) {
		throw new McpCallerError(memoryRequiresPersonActorMessage)
	}
	return user.userId
}

export function requirePersonalMemoryAuth(
	ctx: CapabilityContext,
): PersonalMemoryAuth {
	const user = requireMcpUser(ctx.callerContext)
	const bound = requireMcpRequest(ctx.callerContext)
	const personId = resolvePersonalMemoryPersonId(ctx)
	const request = personalMemoryOwnerRequest({
		request: bound,
		userId: personId,
		personalOrgId: user.personalOrgId,
	})
	return {
		userId: personalMemoryOwnerId({
			userId: personId,
			personalOrgId: user.personalOrgId,
		}),
		request,
		// May be empty for team synthetic MCP users; authorizePersonalMemory
		// loads the acting person's email before entitlement checks.
		email: user.email,
	}
}

const loadPersonEmail: (
	db: D1Database | undefined,
	personOwnerId: OwnerId,
) => Effect.Effect<string | null, unknown> = Effect.fn(
	'meta.meta-memory-owner.loadPersonEmail',
)(function* (db: D1Database | undefined, personOwnerId: OwnerId) {
	if (!db) return null
	{
		const tryExit = yield* Effect.exit(
			Effect.gen(function* () {
				const row = yield* outbound(
					'meta.meta-memory-owner.first',
					() =>
						db
							.prepare(
								`SELECT email FROM users
				 WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
							)
							.bind(personOwnerId)
							.first<{ email: string | null }>(),
					{ timeout: Duration.infinity },
				).pipe(Effect.mapError(outboundCause))
				return row?.email ?? null
			}),
		)
		if (Exit.isFailure(tryExit)) {
			if (Cause.hasInterrupts(tryExit.cause))
				return yield* Effect.failCause(tryExit.cause)

			return null
		} else {
			return tryExit.value
		}
	}
})

export const authorizePersonalMemory: (
	ctx: CapabilityContext,
	permission: OrgPermission,
	memoryId?: string,
) => Effect.Effect<PersonalMemoryAuth, unknown> = Effect.fn(
	'meta.meta-memory-owner.authorizePersonalMemory',
)(function* (
	ctx: CapabilityContext,
	permission: OrgPermission,
	memoryId?: string,
) {
	const auth = requirePersonalMemoryAuth(ctx)
	const user = requireMcpUser(ctx.callerContext)
	const personId = resolvePersonalMemoryPersonId(ctx)
	const actorDiffersFromMcpUser =
		(personId as string) !== (user.userId as string)
	// When memory is owned by the request actor (team job enabler), never use
	// the synthetic MCP user's email for entitlements.
	const email = actorDiffersFromMcpUser
		? (yield* loadPersonEmail(ctx.env.APP_DB, auth.userId)) || ''
		: auth.email || (yield* loadPersonEmail(ctx.env.APP_DB, auth.userId)) || ''
	const resolved: PersonalMemoryAuth = { ...auth, email }
	yield* legacy('authorize', () =>
		authorize(
			{ env: ctx.env, request: resolved.request },
			permission,
			memoryId ? orgResource(resolved.request, 'memory', memoryId) : undefined,
		),
	)
	return resolved
})

export const personalMemoryReadScope: (
	ctx: CapabilityContext,
) => Effect.Effect<
	{ auth: PersonalMemoryAuth; scope: ResourceListScope },
	unknown
> = Effect.fn('meta.meta-memory-owner.personalMemoryReadScope')(function* (
	ctx: CapabilityContext,
) {
	const auth = yield* authorizePersonalMemory(ctx, 'memory:read')
	const scope = yield* legacy('loadResourceListScope', () =>
		loadResourceListScope(
			{ env: ctx.env, request: auth.request },
			'memory:read',
			'memory',
		),
	)
	return { auth, scope }
})
