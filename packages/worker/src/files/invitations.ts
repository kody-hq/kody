import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import {
	inviteAcceptCapability,
	inviteMatchesUser,
} from '#mcp/capabilities/access/invites.ts'
import { hashInviteToken } from '#mcp/capabilities/access/shared.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { getInviteByTokenHash } from '#worker/orgs/access-writes.ts'
import { getOrgById, isOrgActive } from '#worker/orgs/repo.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { fileStoreRpc } from './client.ts'

export const fileInvitationOffer = Effect.fn('files.fileInvitationOffer')(
	function* (ctx: CapabilityContext, token: string) {
		const user = yield* Effect.try(() => requireMcpUser(ctx.callerContext))
		const hash = yield* legacy('files.hashInviteToken', () =>
			hashInviteToken(token),
		)
		const invite = yield* legacy('files.getInviteByTokenHash', () =>
			getInviteByTokenHash(ctx.env.APP_DB, hash),
		)
		const unavailable = {
			ok: false as const,
			message:
				'This invitation is unavailable for this account. Sign in with the email address it was shared with.',
		}
		if (
			!invite ||
			invite.kind !== 'grant' ||
			invite.resourceType !== 'file' ||
			!invite.resourceId ||
			!inviteMatchesUser(invite, user)
		)
			return unavailable
		if (invite.status !== 'pending' && invite.status !== 'accepted')
			return unavailable
		if (
			invite.status === 'pending' &&
			(!Number.isFinite(Date.parse(invite.expiresAt)) ||
				Date.parse(invite.expiresAt) <= (yield* Clock.currentTimeMillis))
		)
			return unavailable
		const org = yield* legacy('files.getInviteOrg', () =>
			getOrgById(ctx.env.APP_DB, invite.orgId),
		)
		if (
			!org?.slug ||
			!(yield* legacy('files.isInviteOrgActive', () =>
				isOrgActive(ctx.env.APP_DB, org.id),
			))
		)
			return unavailable
		const owner = ownerIdFromStored(org.id)
		const resourceId = invite.resourceId
		const file = yield* durableObject('files.readInvitationMetadata', () =>
			fileStoreRpc(ctx.env, owner).metadata(owner, resourceId),
		).pipe(Effect.mapError(outboundCause))
		if (!file?.revisionId || file.trashedAt) return unavailable
		return {
			ok: true as const,
			name: file.name,
			orgSlug: org.slug,
			preset: invite.preset,
			accepted: invite.status === 'accepted',
			href: `/@${encodeURIComponent(org.slug)}/-/files?file=${encodeURIComponent(file.id)}`,
		}
	},
)
export const acceptFileInvitation = Effect.fn('files.acceptFileInvitation')(
	function* (ctx: CapabilityContext, token: string) {
		yield* Effect.try(() => requireMcpRequest(ctx.callerContext))
		const offer = yield* fileInvitationOffer(ctx, token)
		if (!offer.ok) return yield* Effect.fail(new McpCallerError(offer.message))
		if (!offer.accepted)
			yield* legacy('files.acceptInvite', () =>
				Promise.resolve(inviteAcceptCapability.handler({ token }, ctx)),
			)
		return { href: offer.href }
	},
)
