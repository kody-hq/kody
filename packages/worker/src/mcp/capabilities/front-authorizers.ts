import { authorize } from '#worker/authorization/authorize.ts'
import { resolveAccountExportDbUserId } from '#worker/account/export.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	assertCanListProfiles,
	loadAuthorizedChain,
	requireProfilesCaller,
} from '#worker/profiles/service.ts'
import {
	authorizeInviteLinkCreate,
	inviteLinkCreateInput,
} from './access/invite-link-authorization.ts'
import { authorizeCapability } from './authorize-capability.ts'
import { builtinCapabilityAccess } from './builtin-capability-access.generated.ts'
import { builtinCapabilitySurfacePermissions } from './builtin-capability-surface-permissions.generated.ts'
import { requireMcpRequest, requireMcpUser } from './meta/require-user.ts'
import type { CapabilityContext } from './types.ts'

type Check = (args: Record<string, unknown>, ctx: CapabilityContext) => unknown

const requireUserAndRequest: Check = (_args, ctx) => {
	requireMcpUser(ctx.callerContext)
	requireMcpRequest(ctx.callerContext)
}

const authorizeAccountExport: Check = async (_args, ctx) => {
	const user = requireMcpUser(ctx.callerContext)
	await resolveAccountExportDbUserId({
		env: ctx.env,
		personUserId: user.userId,
		email: user.email,
	})
}

export const slicedFrontCapabilityDomains = new Set<string>([
	'access',
	'account',
	'admin',
	'orgs',
	'profiles',
])

export const movedFrontCapabilityNames: ReadonlySet<string> = new Set([
	'accountExportManifest',
	'accountExportSection',
	'adminAppStarterList',
	'adminClientVersionReport',
	'adminCommunityActivityList',
	'adminFeatureFlagList',
	'adminHandleGet',
	'adminOrgGet',
	'adminOrgUsage',
	'adminPackagePlacementFailures',
	'adminReservedUsernameList',
	'inviteLinkCreate',
	'inviteLinkList',
	'orgMemberList',
	'profileGet',
	'profileList',
	'teamList',
	'usageByPackageGet',
	'usageGet',
	'usageTrendGet',
])

type FrontCapabilityCheck = { check?: Check; requireLivePerson?: true }

export const frontCapabilityChecks: ReadonlyMap<string, FrontCapabilityCheck> =
	new Map<string, FrontCapabilityCheck>([
		['accountExportManifest', { check: authorizeAccountExport }],
		['accountExportSection', { check: authorizeAccountExport }],
		['adminAppStarterList', {}],
		['adminClientVersionReport', {}],
		['adminCommunityActivityList', {}],
		['adminFeatureFlagList', {}],
		['adminHandleGet', {}],
		['adminOrgGet', {}],
		['adminOrgUsage', {}],
		['adminPackagePlacementFailures', {}],
		['adminReservedUsernameList', {}],
		[
			'inviteLinkCreate',
			{
				requireLivePerson: true,
				check: (args, ctx) =>
					authorizeInviteLinkCreate(inviteLinkCreateInput.parse(args), ctx),
			},
		],
		[
			'inviteLinkList',
			{
				check: (_args, ctx) =>
					authorize(
						{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
						'member:write',
					),
			},
		],
		['orgMemberList', { check: requireUserAndRequest }],
		[
			'profileGet',
			{
				check: async (args, ctx) => {
					const caller = await requireProfilesCaller(ctx)
					await loadAuthorizedChain(caller, requireId(args.profile_id), 'read')
				},
			},
		],
		[
			'profileList',
			{
				check: async (args, ctx) =>
					assertCanListProfiles(await requireProfilesCaller(ctx), {
						allMembers: args.all_members === true,
					}),
			},
		],
		['teamList', { check: requireUserAndRequest }],
		['usageByPackageGet', { check: requireUserAndRequest }],
		['usageGet', { check: requireUserAndRequest }],
		['usageTrendGet', { check: requireUserAndRequest }],
	])

function requireId(value: unknown) {
	if (typeof value !== 'string' || value.length === 0) {
		throw new McpCallerError('A resource ID is required.')
	}
	return value
}

export function getFrontCapabilityAuthorizer(name: string) {
	const selection = frontCapabilityChecks.get(name)
	const access = builtinCapabilityAccess.get(name)
	const orgPermission = builtinCapabilitySurfacePermissions.get(name)
	if (
		!selection ||
		!access ||
		!orgPermission ||
		!movedFrontCapabilityNames.has(name)
	) {
		throw new McpCallerError(`Capability "${name}" has no front authorizer.`)
	}
	return {
		policy: {
			name,
			...access,
			orgPermission,
			requireLivePerson: selection.requireLivePerson === true,
		},
		check: selection.check,
	}
}

export async function authorizeFrontCapability(
	name: string,
	args: Record<string, unknown>,
	ctx: CapabilityContext,
) {
	const { policy, check } = getFrontCapabilityAuthorizer(name)
	await authorizeCapability(policy, args, ctx)
	await check?.(args, ctx)
}
