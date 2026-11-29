import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Duration from 'effect/Duration'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { statesOf } from '@kody-internal/shared/state-machine.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import {
	grantPresets,
	orgWideManagePermissions,
	resolveGrantPermissions,
	type GrantPreset,
} from '@kody-internal/shared/grant-presets.ts'
import {
	isOrgPermission,
	type OrgPermission,
	type OrgResourceType,
} from '@kody-internal/shared/org-permissions.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import { z } from 'zod'
import { inviteState } from '#worker/orgs/invite-state.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { getMachineCapability } from '#worker/execution-contexts/machine-capabilities.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import {
	authorize,
	computeEffectivePermissions,
	hasOwnerAuthority,
	type OrgResource,
} from '#worker/authorization/authorize.ts'
import {
	credentialPermissionFamily,
	credentialResource,
	findCredentialIdsByLegacyName,
	getOrgCredential,
	legacyNamedCredentialTargets,
} from '#worker/credentials/credential-ids.ts'
import {
	getUsernameFormatValidationError,
	normalizeUsername,
} from '#worker/identity/username.ts'
import { normalizeEmailAddress } from '#worker/email/address.ts'
import {
	CompedSeatLimitError,
	FreeOrgLimitError,
} from '#worker/orgs/billing.ts'
import {
	isGrantResourceType,
	type GrantResourceType,
	type GrantView,
	grantResourceTypes,
	grantSubjectTypes,
	GrantSubjectScopeError,
	OrgSlugValidationError,
} from '#worker/orgs/access-writes.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { fileStoreRpc } from '#worker/files/client.ts'
import { assertMemoryGrantsAllowedOnOrg } from '#mcp/memory/memory-owner.ts'

export const grantPresetSchema = z.enum(grantPresets)

export const grantResourceTypeSchema = z.enum(grantResourceTypes)

export const grantTargetTypeSchema = z.enum([
	...grantResourceTypes,
	...legacyNamedCredentialTargets,
])

type GrantTargetType = z.infer<typeof grantTargetTypeSchema>

/**
 * Resolves a by-name credential target to its credential id, so
 * the grant is stored under `credential`. A name that names more than one
 * credential is refused rather than narrowed to one of them.
 */
export const resolveGrantTarget: (
	ctx: CapabilityContext,
	target: { type: GrantTargetType; id: string },
) => Effect.Effect<
	{ resourceType: GrantResourceType; resourceId: string },
	unknown
> = Effect.fn('access.shared.resolveGrantTarget')(function* (
	ctx: CapabilityContext,
	target: { type: GrantTargetType; id: string },
) {
	const type = target.type
	switch (type) {
		case 'secret':
		case 'integration': {
			const request = requireMcpRequest(ctx.callerContext)
			const credentialIds = yield* legacy('findCredentialIdsByLegacyName', () =>
				findCredentialIdsByLegacyName(ctx.env.APP_DB, request.org.id, {
					type,
					name: target.id,
				}),
			)
			const [credentialId, ...others] = credentialIds
			if (!credentialId) {
				return yield* Effect.fail(
					new McpCallerError(
						`No ${target.type} named "${target.id}" in this organization. Pass resource_type credential with the credential_id from secretList, integrationList, mcpServerList, or secretProviderList.`,
					),
				)
			}
			if (others.length > 0) {
				return yield* Effect.fail(
					new McpCallerError(
						`${target.id} names more than one integration; pass resource_type credential with the credential_id from integrationList or mcpServerList.`,
					),
				)
			}
			return { resourceType: 'credential', resourceId: credentialId }
		}
		default:
			return { resourceType: type, resourceId: target.id }
	}
})

/** Org membership roles, including Admin (Owner authority without `org:delete`). */
export const orgRoleSchema = z.enum(['owner', 'admin', 'member', 'billing'])

/** Grant subjects `accessGrant`, `accessRevoke`, and `accessList` take. */
export const accessSubjectTypes = [...grantSubjectTypes, 'profile'] as const

export const accessGrantSchema = z.object({
	id: z.string(),
	resource_type: grantResourceTypeSchema,
	resource_id: z.string(),
	subject_type: z.enum(accessSubjectTypes),
	subject_id: z.string(),
	preset: grantPresetSchema.nullable(),
	permissions: z.array(z.string()),
	expires_at: z
		.string()
		.nullable()
		.describe('When the grant stops counting (ISO). Null never expires.'),
	allow_changes_despite_unmappable_credentials: z
		.boolean()
		.describe(
			'True when an org Owner or Admin let this subject change or publish the package even while it has unmappable credentials.',
		),
})

/** Invite payload. `status` follows `inviteState` (pending, accepted, revoked, expired). */
export const inviteSchema = z.object({
	id: z.string(),
	org_id: z.string(),
	org_slug: z.string(),
	kind: z.enum(['membership', 'grant']),
	role: orgRoleSchema.nullable(),
	team_ids: z.array(z.string()),
	resource_type: grantResourceTypeSchema.nullable(),
	resource_id: z.string().nullable(),
	preset: grantPresetSchema.nullable(),
	permissions: z.array(z.string()).nullable(),
	invitee_email: z.string().nullable(),
	invitee_username: z.string().nullable(),
	status: z.enum(statesOf(inviteState)),
	expires_at: z.string(),
})

function readStoredPreset(
	value: string | null,
	grantId: string,
): GrantPreset | null {
	if (value === null) return null
	if ((grantPresets as ReadonlyArray<string>).includes(value)) {
		return value as GrantPreset
	}
	throw new Error(`Grant ${grantId} has preset ${value}.`)
}

export function toAccessGrantPayload(grant: GrantView) {
	if (!isGrantResourceType(grant.resourceType)) {
		throw new Error(
			`Grant ${grant.id} has resource type ${grant.resourceType}.`,
		)
	}
	const preset = readStoredPreset(grant.preset, grant.id)
	return {
		id: grant.id,
		resource_type: grant.resourceType,
		resource_id: grant.resourceId,
		subject_type: grant.subjectType,
		subject_id: grant.subjectId,
		preset,
		permissions: grant.permissions,
		expires_at: grant.expiresAt,
		allow_changes_despite_unmappable_credentials:
			grant.allowUnmappableCredentialChanges,
	}
}

export function rethrowAccessError(error: unknown): never {
	if (error instanceof McpCallerError) throw error
	if (
		error instanceof OrgSlugValidationError ||
		error instanceof GrantSubjectScopeError ||
		error instanceof FreeOrgLimitError ||
		error instanceof CompedSeatLimitError
	) {
		throw new McpCallerError(error.message)
	}
	if (error instanceof Error) {
		if (
			/UNIQUE constraint failed: (handles\.handle|orgs\.slug)/.test(
				error.message,
			)
		) {
			throw new McpCallerError('That organization slug is already taken.')
		}
		if (/UNIQUE constraint failed: teams/.test(error.message)) {
			throw new McpCallerError(
				'That team slug is already taken in this organization.',
			)
		}
		if (error.message === 'cannot_remove_last_owner') {
			throw new McpCallerError('The last Owner cannot be removed.')
		}
		if (error.message === 'member_not_found') {
			throw new McpCallerError(
				'That person is not a member of this organization.',
			)
		}
		console.error('access-change-failed', error)
	}
	throw new McpCallerError('Access change failed.')
}

export const requireOrgPermission = Effect.fn(
	'access.shared.requireOrgPermission',
)(function* (ctx: CapabilityContext, permission: OrgPermission) {
	const user = requireMcpUser(ctx.callerContext)
	const request = requireMcpRequest(ctx.callerContext)
	yield* legacy('authorize', () =>
		authorize({ env: ctx.env, request }, permission),
	)
	return { user, request, db: ctx.env.APP_DB }
})

export function manageAccessPermission(
	resourceType: OrgResourceType,
): OrgPermission {
	switch (resourceType) {
		case 'file':
			return 'file:manage_access'
		case 'package':
			return 'package:manage_access'
		case 'app':
			return 'app:manage_access'
		case 'job':
			return 'job:manage_access'
		case 'secret':
			return 'secret:manage_access'
		case 'integration':
			return 'integration:manage_access'
		case 'memory':
			return 'memory:manage_access'
		case 'email':
			return 'email:manage_access'
		case 'execution_context':
		// A machine capability has no access permission of its own: who may
		// change its grants is decided on its context.
		case 'machine_capability':
			return 'execution_context:manage_access'
		default: {
			const exhaustive: never = resourceType
			throw new Error(`Unhandled resource type: ${String(exhaustive)}`)
		}
	}
}

type GrantTargetCheck = {
	family: OrgResourceType | 'org'
	permission: OrgPermission
	resource?: OrgResource
}

/**
 * What `authorizeGrantTarget` / `authorizeGrantRevoke` need. HTTP handlers
 * pass the signed-in app user and request; MCP passes a capability context.
 */
type GrantChangeContext = {
	env: Env
	callerContext: {
		user?: McpCallerContext['user']
		request: McpCallerContext['request']
	}
}

const grantTargetCheck: (
	ctx: GrantChangeContext,
	orgId: OwnerId,
	resourceType: GrantResourceType,
	resourceId: string,
	purpose: 'grant' | 'revoke',
) => Effect.Effect<GrantTargetCheck, unknown> = Effect.fn(
	'access.shared.grantTargetCheck',
)(function* (
	ctx: GrantChangeContext,
	orgId: OwnerId,
	resourceType: GrantResourceType,
	resourceId: string,
	purpose: 'grant' | 'revoke',
) {
	switch (resourceType) {
		case 'org':
			if (resourceId !== orgId) {
				return yield* Effect.fail(
					new McpCallerError(
						'An org grant uses this organization id as resource_id.',
					),
				)
			}
			return { family: 'org', permission: 'member:write' }
		case 'credential': {
			const credential = yield* legacy('getOrgCredential', () =>
				getOrgCredential(ctx.env.APP_DB, orgId, resourceId),
			)
			if (!credential || (purpose === 'grant' && !credential.live)) {
				if (purpose === 'revoke') {
					// The credential is gone, so its family is unknown: revoking a
					// leftover grant needs the organization-level access permission.
					return { family: 'org', permission: 'member:write' }
				}
				return yield* Effect.fail(
					new McpCallerError(
						'Credential was not found in this organization. Pass the credential_id from secretList, integrationList, mcpServerList, or secretProviderList.',
					),
				)
			}
			const family = credentialPermissionFamily(credential.kind)
			return {
				family,
				permission: manageAccessPermission(family),
				resource: credentialResource(orgId, credential),
			}
		}
		case 'file': {
			const file = yield* legacy('metadata', () =>
				fileStoreRpc(ctx.env, orgId).metadata(orgId, resourceId),
			)
			if (!file?.revisionId && purpose === 'grant')
				return yield* Effect.fail(
					new McpCallerError('File was not found in this organization.'),
				)
			return {
				family: 'file',
				permission: 'file:manage_access',
				resource: { type: 'file', id: resourceId, orgId },
			}
		}
		case 'execution_context':
			// Adding run access to someone's machine goes through
			// executionContextShareSet, which only the operator or a Manage
			// holder may call (decision 13b). Removing a share stays here.
			if (purpose === 'grant') {
				return yield* Effect.fail(
					new McpCallerError(
						'Share an execution context with executionContextShareSet; accessGrant does not add execution context grants.',
					),
				)
			}
			return {
				family: resourceType,
				permission: manageAccessPermission(resourceType),
				resource: { type: resourceType, id: resourceId, orgId },
			}
		case 'machine_capability': {
			// Granting machine access has its own rules (the machine sets the
			// ceiling, the shell and host folders stay with the operator), so
			// accessGrant never adds one. Removing a grant stays here.
			if (purpose === 'grant') {
				return yield* Effect.fail(
					new McpCallerError('accessGrant does not add machine access grants.'),
				)
			}
			const capability = yield* legacy('getMachineCapability', () =>
				getMachineCapability(ctx.env.APP_DB, resourceId),
			)
			// The capability is gone: revoking a leftover grant needs the
			// organization-level access permission.
			if (!capability) return { family: 'org', permission: 'member:write' }
			return {
				family: resourceType,
				permission: manageAccessPermission(resourceType),
				resource: {
					type: 'execution_context',
					id: capability.context_id,
					orgId,
				},
			}
		}
		case 'package':
		case 'app':
		case 'job':
		case 'memory':
		case 'email':
			return {
				family: resourceType,
				permission: manageAccessPermission(resourceType),
				resource: {
					type: resourceType,
					id: resourceId,
					orgId,
				},
			}
		default: {
			const exhaustive: never = resourceType
			return yield* Effect.fail(
				new Error(`Unhandled grant resource type: ${String(exhaustive)}`),
			)
		}
	}
})

/**
 * Check the permission that allows changing who can use a resource, and
 * return the permission family its grants resolve against. Organization
 * grants use member:write; every other type uses manage_access on that
 * resource. A credential must exist and be live in the organization.
 */
export const authorizeGrantTarget = Effect.fn(
	'access.shared.authorizeGrantTarget',
)(function* (
	ctx: GrantChangeContext,
	resourceType: GrantResourceType,
	resourceId: string,
) {
	return yield* authorizeGrantChange(ctx, resourceType, resourceId, 'grant')
})

/**
 * Like `authorizeGrantTarget`, for revoking. A grant on a credential that no
 * longer exists can still be revoked with member:write.
 */
export const authorizeGrantRevoke = Effect.fn(
	'access.shared.authorizeGrantRevoke',
)(function* (
	ctx: GrantChangeContext,
	resourceType: GrantResourceType,
	resourceId: string,
) {
	return yield* authorizeGrantChange(ctx, resourceType, resourceId, 'revoke')
})

/**
 * Resolves the target's permission family without checking manage access.
 * The profile grant path separately checks the caller's and parent profiles'
 * permissions (ADR 0092).
 */
export const grantTargetFamily = Effect.fn('access.shared.grantTargetFamily')(
	function* (
		ctx: GrantChangeContext,
		resourceType: GrantResourceType,
		resourceId: string,
	) {
		const request = requireMcpRequest(ctx.callerContext)
		if (resourceType === 'memory') {
			yield* legacy('assertMemoryGrantsAllowedOnOrg', () =>
				assertMemoryGrantsAllowedOnOrg(ctx.env.APP_DB, request.org.id),
			)
		}
		// A profile may get run access the person it acts for already holds, as
		// profileCreate allows; the caller-holds check covers the context itself.
		if (resourceType === 'execution_context') return resourceType
		const check = yield* grantTargetCheck(
			ctx,
			request.org.id,
			resourceType,
			resourceId,
			'grant',
		)
		return check.family
	},
)

const authorizeGrantChange = Effect.fn('access.shared.authorizeGrantChange')(
	function* (
		ctx: GrantChangeContext,
		resourceType: GrantResourceType,
		resourceId: string,
		purpose: 'grant' | 'revoke',
	) {
		const user = requireMcpUser(ctx.callerContext)
		const request = requireMcpRequest(ctx.callerContext)
		if (purpose === 'grant' && resourceType === 'memory') {
			yield* legacy('assertMemoryGrantsAllowedOnOrg', () =>
				assertMemoryGrantsAllowedOnOrg(ctx.env.APP_DB, request.org.id),
			)
		}
		const check = yield* grantTargetCheck(
			ctx,
			request.org.id,
			resourceType,
			resourceId,
			purpose,
		)
		if (resourceType === 'file') {
			const { fileCollaborationAccess } = yield* outbound(
				'access.shared.call',
				() => import('#worker/files/collaboration-access.ts'),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause))
			const { access } = yield* legacy('fileCollaborationAccess', () =>
				fileCollaborationAccess(ctx.env, request, resourceId),
			)
			if (!access.manage)
				return yield* Effect.fail(
					new McpCallerError('File access management is required.'),
				)
		} else
			yield* legacy('authorize', () =>
				authorize({ env: ctx.env, request }, check.permission, check.resource),
			)
		return { user, request, db: ctx.env.APP_DB, family: check.family }
	},
)

/**
 * Org-level permissions that need Owner authority to put on an org grant.
 * Admin may hand out all of these except `org:delete`. `org:write` and
 * `org:delete` would let a delegate elevate past Owner; `member:write` would
 * let a delegate re-delegate; `member:delete` is an Owner-held control a
 * `member:write` holder must not hand out (to anyone, including themselves).
 * The org-wide package and app manage permissions reach every package anyone
 * in the org made, so only Owner authority hands them out. `billing:*` never
 * appears here because it is not grantable on an org grant at all.
 */
const ownerOnlyOrgGrantPermissions: ReadonlySet<OrgPermission> =
	new Set<OrgPermission>([
		'org:delete',
		'org:write',
		'member:write',
		'member:delete',
		...orgWideManagePermissions,
	])

/**
 * Whether a grant hands out or takes away member or billing permissions. Only
 * an organization grant can, and that change needs a live person. Organization
 * grants take only an explicit permission list (presets do not apply to them).
 */
export function grantChangesMemberOrBilling(input: {
	resourceType: string
	permissions: ReadonlyArray<string> | null | undefined
}): boolean {
	if (input.resourceType !== 'org') return false
	return (input.permissions ?? []).some(
		(permission) =>
			permission.startsWith('member:') || permission.startsWith('billing:'),
	)
}

/**
 * Resolve grant permissions for a resource, and require Owner authority when
 * an organization grant includes any of `ownerOnlyOrgGrantPermissions`.
 * Admin may grant those except `org:delete`, which stays Owner-only.
 */
export const resolveAuthorizedGrantPermissions = Effect.fn(
	'access.shared.resolveAuthorizedGrantPermissions',
)(function* (
	ctx: GrantChangeContext,
	input: {
		family: OrgResourceType | 'org'
		preset?: GrantPreset | null
		permissions: Array<OrgPermission> | null
		/** Already on this subject's grant; keeping them needs no Owner. */
		alreadyHeld?: ReadonlyArray<OrgPermission>
	},
) {
	const permissions = yield* Effect.try({
		try: () =>
			resolveGrantPermissions({
				family: input.family,
				preset: input.preset ?? null,
				permissions: input.permissions,
			}),
		catch: (error) =>
			new McpCallerError(
				error instanceof Error ? error.message : 'Invalid grant permissions.',
			),
	})
	if (input.family !== 'org') return permissions
	const ownerOnly = permissions.filter(
		(permission) =>
			ownerOnlyOrgGrantPermissions.has(permission) &&
			!input.alreadyHeld?.includes(permission),
	)
	if (ownerOnly.length === 0) return permissions
	const request = requireMcpRequest(ctx.callerContext)
	const access = yield* legacy('computeEffectivePermissions', () =>
		computeEffectivePermissions({
			env: ctx.env,
			request,
		}),
	)
	// An Admin holds every Owner permission but org:delete, so it may hand
	// out the rest.
	const allowed = access.isOwner
		? true
		: hasOwnerAuthority(access) && !ownerOnly.includes('org:delete')
	if (!allowed) {
		return yield* Effect.fail(
			new McpCallerError(
				`Only an Owner can grant ${ownerOnly.join(', ')} on an organization.`,
			),
		)
	}
	return permissions
})

export function readPermissionList(values: Array<string> | undefined) {
	if (!values) return null
	return values.map((value) => {
		if (!isOrgPermission(value)) {
			throw new McpCallerError(`Unknown permission "${value}".`)
		}
		return value
	})
}

export function requirePresetOrPermissions(input: {
	preset?: GrantPreset
	permissions: Array<OrgPermission> | null
}) {
	if (input.preset && input.permissions && input.permissions.length > 0) {
		throw new McpCallerError('Pass a preset or a permission list, not both.')
	}
	if (!input.preset && (!input.permissions || input.permissions.length === 0)) {
		throw new McpCallerError('Pass a preset or a permission list.')
	}
}

export const requireLiveOrg = Effect.fn('access.shared.requireLiveOrg')(
	function* (db: D1Database, orgId: string) {
		const row = yield* outbound(
			'access.shared.first',
			() =>
				db
					.prepare(
						`SELECT id, slug, display_name
			 FROM orgs
			 WHERE id = ? AND deleted_at IS NULL`,
					)
					.bind(orgId)
					.first<{ id: string; slug: string; display_name: string | null }>(),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))
		if (!row)
			return yield* Effect.fail(
				new McpCallerError('Organization was not found.'),
			)
		return row
	},
)

export const resolvePersonId = Effect.fn('access.shared.resolvePersonId')(
	function* (
		db: D1Database,
		input: { userId?: string | null; username?: string | null },
	) {
		const userId = input.userId?.trim() ?? ''
		const username = input.username?.trim() ?? ''
		if (userId && username) {
			return yield* Effect.fail(
				new McpCallerError('Pass user_id or username, not both.'),
			)
		}
		if (userId) return userId
		if (!username)
			return yield* Effect.fail(new McpCallerError('Pass user_id or username.'))
		const normalized = normalizeUsername(username)
		const formatError = getUsernameFormatValidationError(normalized)
		if (formatError) return yield* Effect.fail(new McpCallerError(formatError))
		const row = yield* outbound(
			'access.shared.first',
			() =>
				db
					.prepare(
						`SELECT stable_user_id FROM users WHERE username = ?${andLiveDeletedAtSql()}`,
					)
					.bind(normalized)
					.first<{ stable_user_id: string }>(),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))
		if (!row?.stable_user_id) {
			return yield* Effect.fail(
				new McpCallerError(`No user named "${normalized}".`),
			)
		}
		return row.stable_user_id
	},
)

export const resolveTeamId = Effect.fn('access.shared.resolveTeamId')(
	function* (
		db: D1Database,
		orgId: string,
		input: { teamId?: string | null; teamSlug?: string | null },
	) {
		const teamId = input.teamId?.trim() ?? ''
		const teamSlug = input.teamSlug?.trim() ?? ''
		if (teamId && teamSlug) {
			return yield* Effect.fail(
				new McpCallerError('Pass team_id or team_slug, not both.'),
			)
		}
		if (teamId) {
			const row = yield* outbound(
				'access.shared.first',
				() =>
					db
						.prepare(
							`SELECT id FROM teams
				 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
						)
						.bind(teamId, orgId)
						.first<{ id: string }>(),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause))
			if (!row) {
				return yield* Effect.fail(
					new McpCallerError('Team was not found in this organization.'),
				)
			}
			return row.id
		}
		if (!teamSlug)
			return yield* Effect.fail(
				new McpCallerError('Pass team_id or team_slug.'),
			)
		const slug = normalizeUsername(teamSlug)
		const formatError = getUsernameFormatValidationError(slug)
		if (formatError) return yield* Effect.fail(new McpCallerError(formatError))
		const row = yield* outbound(
			'access.shared.first',
			() =>
				db
					.prepare(
						`SELECT id FROM teams
			 WHERE org_id = ? AND slug = ? AND deleted_at IS NULL`,
					)
					.bind(orgId, slug)
					.first<{ id: string }>(),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))
		if (!row) {
			return yield* Effect.fail(
				new McpCallerError('Team was not found in this organization.'),
			)
		}
		return row.id
	},
)

export function generateInviteToken() {
	const bytes = new Uint8Array(32)
	crypto.getRandomValues(bytes)
	return toHex(bytes)
}

export const hashInviteToken = Effect.fn('access.shared.hashInviteToken')(
	function* (token: string) {
		return yield* legacy('sha256Hex', () => sha256Hex(token.trim()))
	},
)

export function inviteAcceptPrompt(input: { orgSlug: string; token: string }) {
	return `You are invited to the ${input.orgSlug} organization. Call inviteAccept with this token: ${input.token}. The token is shown once and cannot be looked up later.`
}

export function inviteLinkAcceptPrompt(input: {
	orgSlug: string
	token: string
	url?: string
}) {
	return `Shareable invite link for the ${input.orgSlug} organization. Recipients open ${input.url ?? `/join/${input.token}`} or call inviteLinkAccept with this token: ${input.token}. The credential is shown once; Kody stores only a hash.`
}

export function optionalInviteeEmail(value: string | undefined) {
	if (!value) return null
	const email = normalizeEmailAddress(value)
	if (!email) throw new McpCallerError('Email must be a valid email address.')
	return email
}

export function optionalInviteeUsername(value: string | undefined) {
	if (!value) return null
	const username = normalizeUsername(value)
	const formatError = getUsernameFormatValidationError(username)
	if (formatError) throw new McpCallerError(formatError)
	return username
}
