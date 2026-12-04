import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { resolveSavedPackage } from '#worker/package-invocations/module-artifacts.ts'
import { getGrantById } from '#worker/orgs/access-writes.ts'
import { getLiveOrgMembership } from '#worker/orgs/org-members-list.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { listPackageCollaborators } from '#worker/orgs/package-collaborators.ts'
import { grantPackageToProfile } from '#worker/profiles/package-grants.ts'
import type { PackageCollaboratorView } from '#universal/package-collaborators.ts'
import {
	permissionsForGrantPreset,
	resolveGrantPermissions,
} from '@kody-internal/shared/grant-presets.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import {
	assertCanConfer,
	ConferConflictError,
	conferCommitPredicate,
} from '#worker/authorization/assert-can-confer.ts'
import {
	allowUnmappableCredentialChangesDescription,
	assertCanSetUnmappableCredentialChanges,
	canAllowUnmappableCredentialChanges,
	describeCollaboratorUnmappableCredentials,
} from '#mcp/capabilities/access/unmappable-credential-warnings.ts'
import {
	accessGrantCapability,
	accessRevokeCapability,
} from './access-grants.ts'
import {
	authorizeGrantTarget,
	grantPresetSchema,
	resolvePersonId,
	resolveTeamId,
	rethrowAccessError,
} from './shared.ts'

const collaboratorSchema = z.object({
	grant_id: z.string(),
	subject_type: z.enum(['user', 'team', 'org', 'profile']),
	subject_id: z.string(),
	kind: z
		.enum(['org', 'team', 'member', 'outside', 'profile'])
		.describe(
			'org: everyone in this org, resolved live (current and future members). team: a team in this org. member: an org member. outside: holds this grant without membership (granted elsewhere). profile: an agent profile (ADR 0092), capped at run time by its parents and the person it acts for.',
		),
	username: z.string().nullable(),
	display_name: z.string().nullable(),
	team_slug: z.string().nullable(),
	team_name: z.string().nullable(),
	profile_name: z
		.string()
		.nullable()
		.describe('The profile name, for a profile collaborator.'),
	profile_active: z
		.boolean()
		.nullable()
		.describe(
			'For a profile collaborator: false once it or a parent is revoked or expired, so the grant no longer reaches anything.',
		),
	preset: grantPresetSchema
		.nullable()
		.describe('Null for an advanced grant; see permissions.'),
	permissions: z.array(z.string()),
	created_at: z.string(),
	allow_changes_despite_unmappable_credentials: z
		.boolean()
		.describe(
			'True when an org Owner let this collaborator change or publish the package even while it has unmappable credentials.',
		),
	unmappable_credential_warning: z
		.string()
		.nullable()
		.describe(
			'Set while the package has unmappable credentials and this grant can change or publish it.',
		),
})

const unmappableCredentialsSchema = z
	.object({
		credentials: z.array(
			z.object({
				need_key: z.string(),
				credential_name: z
					.string()
					.nullable()
					.describe('Null when the need has no credential picked yet.'),
			}),
		),
		notice: z.string(),
	})
	.nullable()
	.describe(
		'Null unless the package has unmappable credentials (publisher-supplied or shared with app visitors). While it does, only org Owners can change or publish it unless a grant allows changes despite unmappable credentials.',
	)

const packageSchema = z.object({
	id: z.string(),
	kody_id: z.string(),
	name: z.string(),
})

const packageIdSchema = z.string().min(1).describe('Package id or kody id.')

function toCollaboratorPayload(
	collaborator: PackageCollaboratorView & {
		unmappableCredentialWarning?: string | null
	},
) {
	return {
		grant_id: collaborator.grantId,
		subject_type: collaborator.subjectType,
		subject_id: collaborator.subjectId,
		kind: collaborator.kind,
		username: collaborator.username,
		display_name: collaborator.displayName,
		team_slug: collaborator.teamSlug,
		team_name: collaborator.subjectType === 'team' ? collaborator.label : null,
		profile_name: collaborator.profileName ?? null,
		profile_active: collaborator.profileActive ?? null,
		preset: collaborator.preset,
		permissions: collaborator.permissions,
		created_at: collaborator.createdAt,
		allow_changes_despite_unmappable_credentials:
			collaborator.allowUnmappableCredentialChanges === true,
		unmappable_credential_warning:
			collaborator.unmappableCredentialWarning ?? null,
	}
}

async function decorateCollaborators(
	ctx: CapabilityContext,
	managed: Awaited<ReturnType<typeof loadManagedPackage>>,
	collaborators: ReadonlyArray<PackageCollaboratorView>,
) {
	const request = requireMcpRequest(ctx.callerContext)
	const access = await computeEffectivePermissions({ env: ctx.env, request })
	const described = await describeCollaboratorUnmappableCredentials({
		env: ctx.env,
		orgId: managed.orgId,
		packageId: managed.package.id,
		packageName: managed.package.name,
		collaborators,
		viewerCanAllowChanges: canAllowUnmappableCredentialChanges(
			access,
			packageResource({ id: managed.package.id, userId: managed.orgId }),
		),
		request,
	})
	return {
		collaborators: described.collaborators,
		unmappable_credentials: described.unmappableCredentials
			? {
					credentials: described.unmappableCredentials.credentials.map(
						(credential) => ({
							need_key: credential.needKey,
							credential_name: credential.credentialName,
						}),
					),
					notice: described.unmappableCredentials.notice,
				}
			: null,
	}
}

/** The package in the bound org, once the caller may manage access to it. */
async function loadManagedPackage(ctx: CapabilityContext, packageId: string) {
	const request = requireMcpRequest(ctx.callerContext)
	const savedPackage = await resolveSavedPackage({
		db: ctx.env.APP_DB,
		userId: request.org.id,
		packageIdOrKodyId: packageId.trim(),
	})
	if (!savedPackage) {
		throw new McpCallerError('Package was not found in this organization.')
	}
	await authorizeGrantTarget(ctx, 'package', savedPackage.id)
	return {
		orgId: request.org.id,
		package: {
			id: savedPackage.id,
			kody_id: savedPackage.kodyId,
			name: savedPackage.name,
		},
	}
}

function readSelector(value: string | undefined) {
	const trimmed = value?.trim()
	return trimmed ? trimmed : null
}

/**
 * The team, person, or everyone in the org to add. A person outside the org
 * becomes an outside collaborator, the same direct grant `accessGrant` writes.
 */
async function resolveCollaboratorSubject(
	db: D1Database,
	orgId: string,
	input: {
		team_slug?: string
		team_id?: string
		username?: string
		user_id?: string
		everyone?: boolean
	},
): Promise<{ type: 'user' | 'team' | 'org'; id: string }> {
	const teamSlug = readSelector(input.team_slug)
	const teamId = readSelector(input.team_id)
	const username = readSelector(input.username)
	const userIdInput = readSelector(input.user_id)
	const everyone = input.everyone === true
	if (
		[teamSlug, teamId, username, userIdInput, everyone].filter(Boolean)
			.length !== 1
	) {
		throw new McpCallerError(
			'Pass exactly one of team_slug, team_id, username, user_id, or everyone: true.',
		)
	}
	if (everyone) return { type: 'org', id: orgId }
	if (teamSlug || teamId) {
		return {
			type: 'team',
			id: await resolveTeamId(db, orgId, { teamId, teamSlug }),
		}
	}
	const userId = await resolvePersonId(db, { userId: userIdInput, username })
	const membership = await getLiveOrgMembership(db, orgId, userId)
	if (!membership && userIdInput) {
		const user = await db
			.prepare(
				`SELECT 1 AS found FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(userId)
			.first<{ found: number }>()
		if (!user) throw new McpCallerError('No user with that user_id.')
	}
	return { type: 'user', id: userId }
}

/**
 * Soft-deletes one profile grant on the package once the caller may currently
 * revoke every permission it carries, fenced on that authority at commit.
 */
async function removeProfileGrant(
	ctx: CapabilityContext,
	managed: Awaited<ReturnType<typeof loadManagedPackage>>,
	grantId: string,
): Promise<boolean> {
	const db = ctx.env.APP_DB
	const live = `id = ? AND org_id = ? AND subject_type = 'profile'
	   AND resource_type = 'package' AND resource_id = ? AND deleted_at IS NULL`
	const liveBinds = [grantId, managed.orgId, managed.package.id]
	const found = await db
		.prepare(`SELECT id FROM grants WHERE ${live}`)
		.bind(...liveBinds)
		.first<{ id: string }>()
	if (!found) return false
	const permissions = await db
		.prepare(`SELECT permission FROM grant_permissions WHERE grant_id = ?`)
		.bind(grantId)
		.all<{ permission: OrgPermission }>()
	const proof = await assertCanConfer(
		{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
		packageResource({ id: managed.package.id, userId: managed.orgId }),
		permissions.results.map((row) => row.permission),
		'current',
	)
	const predicate = conferCommitPredicate([proof])
	const now = new Date().toISOString()
	const result = await db
		.prepare(
			`UPDATE grants SET deleted_at = ?, updated_at = ?
			 WHERE ${live} AND ${predicate.sql}`,
		)
		.bind(now, now, ...liveBinds, ...predicate.binds)
		.run()
	if ((result.meta.changes ?? 0) === 0) throw new ConferConflictError()
	return true
}

/** Null when the request is malformed; `accessGrant` then names the problem. */
function requestedPermissions(args: {
	preset?: z.infer<typeof grantPresetSchema>
	permissions?: Array<string>
}): ReadonlyArray<OrgPermission> | null {
	if (Boolean(args.preset) === Boolean(args.permissions)) return null
	try {
		return resolveGrantPermissions({
			family: 'package',
			preset: args.preset ?? null,
			permissions: (args.permissions as Array<OrgPermission>) ?? null,
		})
	} catch {
		return null
	}
}

/** Shared write operation. MCP enriches its response separately; website writes
 * return an acknowledgement without depending on a subsequent list read. */
export async function setPackageCollaboratorAccess(
	args: Parameters<typeof resolveCollaboratorSubject>[2] & {
		package_id: string
		preset?: z.infer<typeof grantPresetSchema>
		permissions?: Array<string>
		profile_id?: string
		allow_changes_despite_unmappable_credentials?: boolean
	},
	ctx: CapabilityContext,
) {
	const managed = await loadManagedPackage(ctx, args.package_id)
	const profileId = readSelector(args.profile_id)
	if (profileId) {
		if (
			[args.team_slug, args.team_id, args.username, args.user_id].some(
				(value) => readSelector(value),
			) ||
			args.everyone
		) {
			throw new McpCallerError(
				'Pass exactly one of team_slug, team_id, username, user_id, everyone: true, or profile_id.',
			)
		}
		if (!args.preset) {
			throw new McpCallerError(
				'Profile grants take a preset (read, use, contribute, or manage), not a permissions list.',
			)
		}
		if (args.allow_changes_despite_unmappable_credentials !== undefined) {
			throw new McpCallerError(
				'allow_changes_despite_unmappable_credentials is per person or team. A profile follows the person it acts for.',
			)
		}
		const request = requireMcpRequest(ctx.callerContext)
		await assertCanConfer(
			{ env: ctx.env, request },
			packageResource({ id: managed.package.id, userId: managed.orgId }),
			permissionsForGrantPreset('package', args.preset),
			null,
		)
		await grantPackageToProfile({
			env: ctx.env,
			request,
			packageId: managed.package.id,
			profileId,
			preset: args.preset,
		})
		return {
			managed,
			subject: { type: 'profile' as const, id: profileId },
			warnings: [] as Array<string>,
		}
	}
	const subject = await resolveCollaboratorSubject(
		ctx.env.APP_DB,
		managed.orgId,
		args,
	)
	await assertCanSetUnmappableCredentialChanges(ctx, {
		resourceType: 'package',
		resourceId: managed.package.id,
		subjectType: subject.type,
		allow: args.allow_changes_despite_unmappable_credentials,
	})
	const conferred = requestedPermissions(args)
	if (conferred) {
		await assertCanConfer(
			{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
			packageResource({ id: managed.package.id, userId: managed.orgId }),
			conferred,
			null,
		)
	}
	const granted = await accessGrantCapability.handler(
		{
			resource_type: 'package',
			resource_id: managed.package.id,
			subject_type: subject.type,
			subject_id: subject.id,
			preset: args.preset,
			permissions: args.permissions,
			...(args.allow_changes_despite_unmappable_credentials === undefined
				? {}
				: {
						allow_changes_despite_unmappable_credentials:
							args.allow_changes_despite_unmappable_credentials,
					}),
		},
		ctx,
	)
	return { managed, subject, warnings: granted.warnings }
}

export const packageCollaboratorListCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'packageCollaboratorList',
		contextRuns: 'allow',
		orgPermission: 'none',
		description:
			'List who can use one package in the organization this request is bound to: teams, org members, and outside collaborators with their preset (Read, Use, Contribute, or Manage) and grant_id. package_id takes the package id or its kody id. You need manage access on the package. Add a team or org member, or change their preset, with packageCollaboratorSet; remove one with packageCollaboratorRemove.',
		keywords: [
			'collaborators',
			'package',
			'access',
			'grant',
			'share',
			'who has access',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			package_id: packageIdSchema,
		}),
		outputSchema: z.object({
			package: packageSchema,
			collaborators: z.array(collaboratorSchema),
			unmappable_credentials: unmappableCredentialsSchema,
		}),
		async handler(args, ctx) {
			try {
				const managed = await loadManagedPackage(ctx, args.package_id)
				const listed = await listPackageCollaborators({
					db: ctx.env.APP_DB,
					orgId: managed.orgId,
					packageId: managed.package.id,
				})
				const decorated = await decorateCollaborators(
					ctx,
					managed,
					listed.collaborators,
				)
				return {
					package: managed.package,
					collaborators: decorated.collaborators.map(toCollaboratorPayload),
					unmappable_credentials: decorated.unmappable_credentials,
				}
			} catch (error) {
				rethrowAccessError(error)
			}
		},
	},
)

export const packageCollaboratorSetCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'packageCollaboratorSet',
		contextRuns: 'deny',
		orgPermission: 'none',
		description:
			'Add a team, a person, or everyone in this organization as a collaborator on one package in the organization this request is bound to, or change the preset of one who already is. Pass exactly one of team_slug, team_id, username, user_id, everyone: true, or profile_id (an agent profile, profiles experiment), and a preset (read, use, contribute, or manage). read shares only the source: they can read, clone, and fork it into their own Kody (packageFork) but cannot run the package or open its app. A username outside this organization becomes an outside collaborator. everyone covers current and future members, resolved live, so someone who leaves loses it at once; the package stays private to everyone else. No role reaches the package without a grant, Owners and Admins included. You need manage access on the package and may give only permissions you hold yourself. Member, team, and org grants are audited like accessGrant; profile grants are not audited yet.',
		keywords: [
			'collaborators',
			'package',
			'access',
			'grant',
			'share',
			'add team',
			'add member',
			'outside collaborator',
			'read only',
			'share source',
			'preset',
		],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			package_id: packageIdSchema,
			team_slug: z.string().min(1).optional(),
			team_id: z.string().min(1).optional(),
			username: z
				.string()
				.min(1)
				.optional()
				.describe(
					'Username of the person, without the leading @. People outside this organization become outside collaborators.',
				),
			user_id: z.string().min(1).optional(),
			profile_id: z
				.string()
				.min(1)
				.optional()
				.describe(
					'A profile id from profileList. Every parent profile must already hold the preset on this package; the profile never gets more than the person it acts for.',
				),
			everyone: z
				.boolean()
				.optional()
				.describe(
					'true: everyone in this organization (current and future members).',
				),
			preset: grantPresetSchema.optional(),
			permissions: z
				.array(z.string().min(1))
				.optional()
				.describe(
					'Advanced grant: package permissions (package:read, package:execute, package:write, package:publish, package:delete, package:manage_access). Do not combine with preset.',
				),
			allow_changes_despite_unmappable_credentials: z
				.boolean()
				.optional()
				.describe(allowUnmappableCredentialChangesDescription),
		}),
		outputSchema: z.object({
			package: packageSchema,
			collaborator: collaboratorSchema,
			warnings: z
				.array(z.string())
				.describe(
					'Share-time warnings, e.g. the package has unmappable credentials this collaborator could make its code use. The grant was still saved.',
				),
		}),
		async handler(args, ctx) {
			try {
				const { managed, subject, warnings } =
					await setPackageCollaboratorAccess(args, ctx)
				const db = ctx.env.APP_DB
				const listed = await listPackageCollaborators({
					db,
					orgId: managed.orgId,
					packageId: managed.package.id,
				})
				const collaborator = listed.collaborators.find(
					(entry) =>
						entry.subjectType === subject.type &&
						entry.subjectId === subject.id,
				)
				if (!collaborator) throw new Error('Collaborator grant was not saved.')
				const decorated = await decorateCollaborators(ctx, managed, [
					collaborator,
				])
				return {
					package: managed.package,
					collaborator: toCollaboratorPayload(
						decorated.collaborators[0] ?? collaborator,
					),
					warnings,
				}
			} catch (error) {
				rethrowAccessError(error)
			}
		},
	},
)

export const packageCollaboratorRemoveCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'packageCollaboratorRemove',
		contextRuns: 'deny',
		orgPermission: 'none',
		description:
			'Remove one collaborator from a package in the organization this request is bound to, by the grant_id from packageCollaboratorList. Works for teams, org members, and outside collaborators. You need manage access on the package and must still hold every permission the grant carries. Member, team, and org removals are audited like accessRevoke; profile grant removals are not audited yet.',
		keywords: ['collaborators', 'package', 'access', 'revoke', 'remove'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: z.object({
			package_id: packageIdSchema,
			grant_id: z.string().min(1),
		}),
		outputSchema: z.object({
			grant_id: z.string(),
			removed: z.literal(true),
		}),
		async handler(args, ctx) {
			try {
				const managed = await loadManagedPackage(ctx, args.package_id)
				const grant = await getGrantById({
					db: ctx.env.APP_DB,
					orgId: managed.orgId,
					grantId: args.grant_id.trim(),
				})
				if (
					!grant &&
					(await removeProfileGrant(ctx, managed, args.grant_id.trim()))
				) {
					return { grant_id: args.grant_id.trim(), removed: true as const }
				}
				if (
					!grant ||
					grant.resourceType !== 'package' ||
					grant.resourceId !== managed.package.id
				) {
					throw new McpCallerError(
						'That collaborator no longer has access to this package.',
					)
				}
				await assertCanConfer(
					{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
					packageResource({ id: managed.package.id, userId: managed.orgId }),
					grant.permissions,
					'current',
				)
				await accessRevokeCapability.handler({ grant_id: grant.id }, ctx)
				return { grant_id: grant.id, removed: true as const }
			} catch (error) {
				rethrowAccessError(error)
			}
		},
	},
)
