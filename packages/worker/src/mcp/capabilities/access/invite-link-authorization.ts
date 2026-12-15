import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	authorize,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { readInviteLinkOptions } from '#worker/orgs/invite-link-options.ts'
import { inviteRoleDenial, isSeatRole } from '#worker/orgs/admin-role-rules.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import {
	assertInviteLinkTeamsInOrg,
	isInviteLinkRole,
	normalizeInviteLinkTeamIds,
	targetIsLive,
	type InviteLinkTarget,
} from '#worker/orgs/invite-links.ts'
import { assertCompedSeatAvailable } from '#worker/orgs/billing.ts'
import { isOrgActive } from '#worker/orgs/repo.ts'
import { resolveSavedPackage } from '#worker/package-invocations/module-artifacts.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import type { CapabilityContext } from '../types.ts'
import {
	authorizeGrantTarget,
	grantPresetSchema,
	requireLiveOrg,
	rethrowAccessError,
} from './shared.ts'

export const inviteLinkKindSchema = z.enum(['membership', 'team', 'resource'])
export const inviteLinkRoleSchema = z.enum(['member', 'billing'])
export const inviteLinkCreateInput = z.object({
	kind: inviteLinkKindSchema.optional(),
	role: inviteLinkRoleSchema.optional(),
	team_ids: z.array(z.string().min(1)).optional(),
	team_id: z.string().min(1).optional(),
	resource_type: z.literal('package').optional(),
	resource_id: z.string().min(1).optional(),
	preset: grantPresetSchema.optional(),
	label: z.string().optional(),
	allowed_email_domains: z.array(z.string().min(1)).optional(),
	max_uses: z.number().int().positive().optional(),
	expires_in_days: z.number().int().min(1).max(365).optional(),
})

export async function authorizeInviteLinkCreate(
	args: z.infer<typeof inviteLinkCreateInput>,
	ctx: CapabilityContext,
) {
	try {
		const user = requireMcpUser(ctx.callerContext)
		const request = requireMcpRequest(ctx.callerContext)
		const db = ctx.env.APP_DB
		const org = await requireLiveOrg(db, request.org.id)
		const kind = args.kind ?? 'membership'
		const parsedOptions = readInviteLinkOptions({
			allowedEmailDomains: args.allowed_email_domains,
			maxUses: args.max_uses,
			expiresInDays: args.expires_in_days,
		})
		if (!parsedOptions.ok) {
			throw new McpCallerError(parsedOptions.error)
		}
		const { allowedEmailDomains, maxUses, expiresAt } = parsedOptions.options
		let target: InviteLinkTarget
		let teamIds: Array<string> | null = null
		switch (kind) {
			case 'membership': {
				await authorize({ env: ctx.env, request }, 'member:write')
				if (await isPersonalOrg(db, request.org.id)) {
					throw new McpCallerError(
						'Membership for your personal organization is managed with your account. Create a team organization to invite people.',
					)
				}
				if (
					args.team_id ||
					args.resource_type ||
					args.resource_id ||
					args.preset
				) {
					throw new McpCallerError(
						'Membership invite links do not take team_id, resource_type, resource_id, or preset. Use kind team or kind resource for that.',
					)
				}
				const role = args.role ?? 'member'
				if (!isInviteLinkRole(role)) {
					throw new McpCallerError(
						'Invite links cannot grant the Owner or Admin role.',
					)
				}
				const inviteDenial = inviteRoleDenial({
					actor: await computeEffectivePermissions({
						env: ctx.env,
						request,
					}),
					role,
				})
				if (inviteDenial) throw new McpCallerError(inviteDenial)
				teamIds = args.team_ids ?? []
				target = { kind: 'membership', role }
				break
			}
			case 'team': {
				await authorize({ env: ctx.env, request }, 'team:write')
				await authorize({ env: ctx.env, request }, 'member:write')
				if (await isPersonalOrg(db, request.org.id)) {
					throw new McpCallerError(
						'Teams are not available in a personal organization.',
					)
				}
				if (
					args.role ||
					(args.team_ids && args.team_ids.length > 0) ||
					args.resource_type ||
					args.resource_id ||
					args.preset
				) {
					throw new McpCallerError(
						'Team invite links take team_id only. Use kind membership for a role and teams, or kind resource for a package.',
					)
				}
				const teamId = args.team_id?.trim() ?? ''
				if (!teamId) {
					throw new McpCallerError('Team invite links need team_id.')
				}
				target = { kind: 'team', teamId }
				break
			}
			case 'resource': {
				if (
					args.role ||
					args.team_id ||
					(args.team_ids && args.team_ids.length > 0)
				) {
					throw new McpCallerError(
						'Resource invite links do not take a role or teams. Use kind membership or kind team for that.',
					)
				}
				if (args.resource_type && args.resource_type !== 'package') {
					throw new McpCallerError(
						'Resource invite links only support resource_type package.',
					)
				}
				if (!args.resource_id) {
					throw new McpCallerError('Resource invite links need resource_id.')
				}
				if (!args.preset) {
					throw new McpCallerError(
						'Resource invite links need a preset (read, use, contribute, or manage).',
					)
				}
				const savedPackage = await resolveSavedPackage({
					db,
					userId: request.org.id,
					packageIdOrKodyId: args.resource_id.trim(),
				})
				if (!savedPackage) {
					throw new McpCallerError(
						'Package was not found in this organization.',
					)
				}
				await authorizeGrantTarget(ctx, 'package', savedPackage.id)
				target = {
					kind: 'resource',
					resourceType: 'package',
					resourceId: savedPackage.id,
					preset: args.preset,
				}
				break
			}
			default: {
				const exhaustive: never = kind
				throw new Error(`Unknown invite link kind: ${String(exhaustive)}`)
			}
		}
		if (!(await isOrgActive(db, request.org.id))) {
			throw new McpCallerError('This organization is not active.')
		}
		if (
			target.kind === 'team' ||
			(target.kind === 'membership' && isSeatRole(target.role))
		) {
			await assertCompedSeatAvailable(db, request.org.id)
		}
		if (!(await targetIsLive(db, request.org.id, target))) {
			throw new McpCallerError(
				target.kind === 'team'
					? 'That team was not found in this organization.'
					: 'That package was not found in this organization.',
			)
		}
		await assertInviteLinkTeamsInOrg(
			db,
			request.org.id,
			normalizeInviteLinkTeamIds(teamIds),
		)
		return {
			user,
			request,
			db,
			org,
			target,
			teamIds,
			allowedEmailDomains,
			maxUses,
			expiresAt,
		}
	} catch (error) {
		rethrowAccessError(error)
	}
}
