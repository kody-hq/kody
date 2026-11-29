import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { personalOrgTeamWriteResponse } from '#app/handlers/org-teams.ts'
import {
	inviteLinkUrl,
	readInviteLinkOptions,
} from '#app/invite-link-options.ts'
import {
	orgHasPermission,
	resolveOrgManagementAccess,
} from '#app/org-management-access.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	createOrgInviteLink,
	generateInviteLinkToken,
	hashInviteLinkToken,
	revokeOrgInviteLink,
} from '#worker/orgs/invite-links.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'

/**
 * Team links add the person to the org (as Member when they are not one yet)
 * and to one team, so managing them takes both team:write and member:write.
 */
const resolveTeamLinkAccess = Effect.fn(
	'org-teams-invite-links.resolveTeamLinkAccess',
)(function* (
	request: Request,
	env: Env,
	user: InviteOperationContext['user'],
	orgSlug: string,
) {
	const access = yield* legacy(
		'org-teams-invite-links.resolveTeamLinkAccess.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				env,
				user,
				permission: 'team:write',
				orgSlug,
			}),
	)
	if (!access.ok) {
		return {
			ok: false as const,
			response: operationResult(
				{ ok: false as const, error: access.error },
				access.status,
			),
		}
	}
	if (access.org.personal) {
		return { ok: false as const, response: personalOrgTeamWriteResponse() }
	}
	if (
		!(yield* legacy(
			'org-teams-invite-links.resolveTeamLinkAccess.orgHasPermission',
			() => orgHasPermission(env, user, 'member:write'),
		))
	) {
		return {
			ok: false as const,
			response: operationResult(
				{
					ok: false as const,
					error:
						'Team links also add people to the organization, so they need permission to manage members.' as const,
				},
				403,
			),
		}
	}
	return { ok: true as const, user, org: access.org }
})

export const createTeamInviteLink = Effect.fn(
	'org-teams-invite-links.createTeamInviteLink',
)(function* ({
	env,
	request,
	user,
	orgSlug,
	...fields
}: InviteOperationContext & {
	orgSlug: string
	teamId?: string
	linkId?: string
	maxUses?: string | number | null
	expiresInDays?: string | number | null
	allowedEmailDomains?: string | string[]
}) {
	const access = yield* resolveTeamLinkAccess(request, env, user, orgSlug)
	if (!access.ok) return access.response
	const { org } = access
	const body = fields
	const teamId = typeof body?.teamId === 'string' ? body.teamId.trim() : ''
	if (!teamId) {
		return operationResult(
			{ ok: false as const, error: 'Choose a team.' as const },
			400,
		)
	}
	const parsedOptions = readInviteLinkOptions(body)
	if (!parsedOptions.ok) {
		return operationResult(
			{ ok: false as const, error: parsedOptions.error },
			400,
		)
	}
	const { allowedEmailDomains, maxUses, expiresAt } = parsedOptions.options
	const token = generateInviteLinkToken()
	const tokenHash = yield* legacy(
		'org-teams-invite-links.createTeamInviteLink.hashInviteLinkToken',
		() => hashInviteLinkToken(token),
	)
	return yield* Effect.gen(function* () {
		const created = yield* legacy(
			'org-teams-invite-links.createTeamInviteLink.createOrgInviteLink',
			() =>
				createOrgInviteLink({
					db: env.APP_DB,
					orgId: org.id,
					target: { kind: 'team', teamId },
					createdByUserId: user.mcpUser.userId,
					tokenHash,
					allowedEmailDomains,
					maxUses,
					expiresAt,
					audit: orgAuditWriterFromRequest(env, user.request),
				}),
		)
		return operationResult({
			ok: true as const,
			inviteLink: {
				id: created.id,
				teamId,
				expiresAt: created.expiresAt,
				maxUses: created.maxUses,
				url: inviteLinkUrl(request, token),
			},
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				return operationResult(
					{
						ok: false as const,
						error:
							error instanceof Error
								? error.message
								: 'Unable to create that invite link.',
					},
					400,
				)
			}),
		),
	)
})

export const revokeTeamInviteLink = Effect.fn(
	'org-teams-invite-links.revokeTeamInviteLink',
)(function* ({
	env,
	request,
	user,
	orgSlug,
	...fields
}: InviteOperationContext & {
	orgSlug: string
	teamId?: string
	linkId?: string
	maxUses?: string | number | null
	expiresInDays?: string | number | null
	allowedEmailDomains?: string | string[]
}) {
	const access = yield* resolveTeamLinkAccess(request, env, user, orgSlug)
	if (!access.ok) return access.response
	const { org } = access
	const body = fields
	const linkId = typeof body?.linkId === 'string' ? body.linkId.trim() : ''
	if (!linkId) {
		return operationResult(
			{ ok: false as const, error: 'An invite link is required.' as const },
			400,
		)
	}
	const outcome2 = yield* Effect.gen(function* () {
		yield* legacy(
			'org-teams-invite-links.revokeTeamInviteLink.revokeOrgInviteLink',
			() =>
				revokeOrgInviteLink({
					db: env.APP_DB,
					orgId: org.id,
					linkId,
					scope: { kind: 'team' },
					audit: orgAuditWriterFromRequest(env, user.request),
				}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				return {
					value: operationResult(
						{
							ok: false as const,
							error:
								error instanceof Error
									? error.message
									: 'Unable to revoke that invite link.',
						},
						400,
					),
				}
			}),
		),
	)
	if (outcome2) return outcome2.value
	return operationResult({ ok: true as const, revokedLinkId: linkId })
})

type InviteOperationContext = {
	env: Env
	request: Request
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
}
