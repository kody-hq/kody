import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	acceptAddressedInvite,
	declineAddressedInvite,
} from '#mcp/capabilities/access/invites.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	getInviteByIdAnyOrg,
	type StoredInvite,
} from '#worker/orgs/access-writes.ts'
import {
	CompedSeatLimitError,
	FreeOrgLimitError,
} from '#worker/orgs/billing.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { routes } from '#universal/routes.ts'
import { orgOverviewPath } from '#universal/org-pages.ts'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

function notFound() {
	return operationResult(
		{ ok: false, error: 'This invite is no longer waiting on you.' },
		404,
	)
}

/**
 * The invite behind a recipient action, or a response to send instead. An
 * invite addressed by email needs that email verified, so signing up with
 * someone else's address does not let you act on their invites.
 */
const loadRecipientInvite = Effect.fn('account-invites.loadRecipientInvite')(
	function* (env: Env, user: AuthenticatedUser, inviteId: string) {
		const invite = inviteId
			? yield* legacy(
					'account-invites.loadRecipientInvite.getInviteByIdAnyOrg',
					() => getInviteByIdAnyOrg(env.APP_DB, inviteId),
				)
			: null
		if (!invite) return notFound()
		if (invite.inviteeEmail && !user.emailVerified) {
			return operationResult(
				{
					ok: false as const,
					error: 'Verify your email to answer this invite.' as const,
				},
				403,
			)
		}
		return invite
	},
)

function callerErrorResponse(error: unknown) {
	if (
		error instanceof McpCallerError ||
		error instanceof FreeOrgLimitError ||
		error instanceof CompedSeatLimitError
	) {
		return Effect.succeed(
			operationResult({ ok: false, error: error.message }, 400),
		)
	}
	return Effect.fail(error)
}

function recipient(user: AuthenticatedUser) {
	return {
		userId: user.mcpUser.userId,
		email: user.email,
		username: user.username,
	}
}

const redirectAfterAccept = Effect.fn('account-invites.redirectAfterAccept')(
	function* (db: D1Database, invite: StoredInvite, orgSlug: string) {
		if (
			invite.kind === 'grant' &&
			invite.resourceType === 'package' &&
			invite.resourceId
		) {
			const pkg = yield* d1('account-invites.redirectAfterAccept.first', () =>
				db
					.prepare(
						`SELECT kody_id FROM saved_packages
				 WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
					)
					.bind(invite.resourceId, invite.orgId)
					.first<{ kody_id: string }>(),
			).pipe(Effect.mapError(outboundCause))
			if (pkg) {
				return routes.communityPackage.href({
					username: orgSlug,
					kodyId: pkg.kody_id,
				})
			}
		}
		// Members land on the workspace Overview; grant-only collaborators have
		// none, so they open the org home that lists what was shared.
		return invite.kind === 'membership'
			? orgOverviewPath(orgSlug)
			: `/@${orgSlug}`
	},
)

/** Accept an invite addressed to this person from Waiting or Organizations. */
export const acceptWebsiteInvite = Effect.fn(
	'account-invites.acceptWebsiteInvite',
)(function* ({
	env,
	user,
	inviteId,
}: InviteOperationContext & { inviteId: string }) {
	const invite = yield* loadRecipientInvite(env, user, inviteId)
	if ('data' in invite) return invite
	return yield* Effect.gen(function* () {
		const org = yield* legacy(
			'account-invites.acceptWebsiteInvite.acceptAddressedInvite',
			() =>
				acceptAddressedInvite({
					db: env.APP_DB,
					env,
					invite,
					user: recipient(user),
					audit: orgAuditWriterFromRequest(env, user.request),
				}),
		)
		return operationResult({
			ok: true as const,
			redirectTo: yield* redirectAfterAccept(env.APP_DB, invite, org.slug),
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				return yield* callerErrorResponse(error)
			}),
		),
	)
})

export const declineWebsiteInvite = Effect.fn(
	'account-invites.declineWebsiteInvite',
)(function* ({
	env,
	user,
	inviteId,
}: InviteOperationContext & { inviteId: string }) {
	const invite = yield* loadRecipientInvite(env, user, inviteId)
	if ('data' in invite) return invite
	return yield* Effect.gen(function* () {
		yield* legacy(
			'account-invites.declineWebsiteInvite.declineAddressedInvite',
			() =>
				declineAddressedInvite({
					db: env.APP_DB,
					invite,
					user: recipient(user),
					audit: orgAuditWriterFromRequest(env, user.request),
				}),
		)
		return operationResult({ ok: true as const })
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				return yield* callerErrorResponse(error)
			}),
		),
	)
})

type InviteOperationContext = {
	env: Env
	request: Request
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
}
