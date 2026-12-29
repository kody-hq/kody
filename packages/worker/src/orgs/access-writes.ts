import { grantTableForResource } from '#worker/repos/grants.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	IllegalStateTransitionError,
	sqlSourcesOf,
	parseState,
	nextState,
} from '@kody-internal/shared/state-machine.ts'
/**
 * Org access writes and planners for memberships, teams, grants, and invites.
 * Access mutations and their epoch bumps commit in the same D1 batch.
 */
import {
	grantPresets,
	resolveGrantPermissions,
	type GrantPreset,
} from '@kody-internal/shared/grant-presets.ts'
import {
	chatCreationPermissions,
	readStoredOrgPermissions,
	type OrgGrantResourceType,
	type OrgPermission,
	type OrgResourceType,
} from '@kody-internal/shared/org-permissions.ts'
import { mintPersonId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	orgRoles,
	type OrgRole,
} from '@kody-internal/shared/request-context.ts'
import { bumpAccessEpochStatement } from '#worker/authorization/access-compile.ts'
import { normalizeUsername } from '#worker/identity/username.ts'
import {
	FREE_ORG_LIMIT_MESSAGE,
	FreeOrgLimitError,
	MAX_FREE_ORGS_PER_USER,
	liveFreeOwnedOrgCountSql,
	compedSeatCapFullSql,
	CompedSeatLimitError,
	readFullCompedSeatCap,
} from '#worker/orgs/billing.ts'
import { isSeatRole } from '#worker/orgs/admin-role-rules.ts'
import { isActiveSiteAdmin } from '#worker/identity/permissions-db.ts'
import { grantPermissionsStatements } from './grant-permissions.ts'
import { getOrgHandleClaim } from '#worker/orgs/org-handle-claim.ts'
import type { OrgProfileVisibility } from '#worker/orgs/org-public-profile.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
import {
	commitOrgAuditOutbox,
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
	recordOrgAuditEvent,
	runAppDbBatchWithOrgAudit,
	type OrgAuditOutboxEvent,
	type OrgAuditWriter,
} from './org-audit.ts'
import { inviteState, type InviteStatus } from './invite-state.ts'
import type { StagedInviteGrant } from '#universal/org-people-mutations.ts'

export type { InviteStatus } from './invite-state.ts'
export type { StagedInviteGrant } from '#universal/org-people-mutations.ts'

export type StoredStagedInviteGrant = StagedInviteGrant & {
	authorizedByUserId?: string
}

const inviteDecisionGuard = sqlSourcesOf(inviteState, 'ACCEPT', ['pending'])

async function runAccessBatchWithAudit(input: {
	db: D1Database
	audit: OrgAuditWriter
	statements: Array<{ run(): Promise<unknown> }>
	event: OrgAuditOutboxEvent
	/** Audit and report `changed` only when the last statement changed a row. */
	onlyIfChanged?: boolean
}) {
	return runAppDbBatchWithOrgAudit({
		appDb: input.db,
		audit: input.audit,
		statements: input.statements,
		event: input.event,
		onlyIfChanged: input.onlyIfChanged,
	})
}

/**
 * Who a grant applies to. `org` is everyone in the grant's own org (any live
 * membership); its id is always the grant's org id, and access checks resolve
 * it against org_memberships at check time.
 */
export type GrantSubject =
	| { type: 'user'; id: string }
	| { type: 'team'; id: string }
	| { type: 'org'; id: string }

export type GrantSubjectType = GrantSubject['type']

export const grantSubjectTypes = [
	'user',
	'team',
	'org',
] as const satisfies ReadonlyArray<GrantSubjectType>

function isGrantSubjectType(value: string): value is GrantSubjectType {
	return (grantSubjectTypes as ReadonlyArray<string>).includes(value)
}

/**
 * Refuses an "everyone in this organization" grant that names another org or
 * sits on the org itself (org-level permissions come from roles and org
 * grants to a person or team, never to everyone).
 */
export class GrantSubjectScopeError extends Error {}

function assertGrantSubjectInOrg(input: {
	orgId: string
	resourceType: string
	subject: GrantSubject
}) {
	if (input.subject.type !== 'org') return
	if (input.subject.id !== input.orgId) {
		throw new GrantSubjectScopeError(
			'An everyone-in-this-organization grant must name the organization it is made in.',
		)
	}
	if (
		input.resourceType === 'org' ||
		input.resourceType === 'execution_context'
	) {
		throw new GrantSubjectScopeError(
			`An everyone-in-this-organization grant cannot target resource_type ${input.resourceType}.`,
		)
	}
}

async function runBatch(
	db: D1Database,
	statements: Array<{ run(): Promise<unknown> }>,
) {
	if (typeof db.batch === 'function') {
		return await db.batch(statements as Array<D1PreparedStatement>)
	}
	const results: Array<unknown> = []
	for (const statement of statements) {
		results.push(await statement.run())
	}
	return results
}

function changesOf(result: unknown) {
	if (
		typeof result === 'object' &&
		result &&
		'meta' in result &&
		typeof result.meta === 'object' &&
		result.meta &&
		'changes' in result.meta
	) {
		return Number(result.meta.changes)
	}
	return 1
}

/**
 * Resource types a grant may target. `org` is organization-level permissions.
 * `credential` grants are keyed by stable credential id.
 */
/**
 * Where a grant came from. `created` is the creator's own grant on a
 * resource they made; org transfer re-points or drops it.
 */
const grantOrigins = ['manual', 'created'] as const

export type GrantOrigin = (typeof grantOrigins)[number]

export const grantResourceTypes = [
	'package',
	'chat',
	'file',
	'app',
	'job',
	'credential',
	'memory',
	'email',
	'execution_context',
	'machine_capability',
	'org',
] as const

export type GrantResourceType = (typeof grantResourceTypes)[number]

type MissingGrantResource = Exclude<
	OrgGrantResourceType,
	Exclude<GrantResourceType, 'org'>
>
const grantResourceTypesCoverOrgResources: MissingGrantResource extends never
	? true
	: never = true
void grantResourceTypesCoverOrgResources

export function isGrantResourceType(value: string): value is GrantResourceType {
	return (grantResourceTypes as ReadonlyArray<string>).includes(value)
}

function isOrgRole(value: string): value is OrgRole {
	return (orgRoles as ReadonlyArray<string>).includes(value)
}

function isGrantPreset(value: string): value is GrantPreset {
	return (grantPresets as ReadonlyArray<string>).includes(value)
}

export async function createTeam(input: {
	db: D1Database
	orgId: string
	slug: string
	name: string
	description?: string | null
	createdByUserId: string
	audit: OrgAuditWriter
}) {
	const slug = normalizeUsername(input.slug)?.toLowerCase()
	if (!slug) throw new Error('Team slug is required.')
	const id = crypto.randomUUID()
	const now = new Date().toISOString()
	await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		statements: [
			input.db
				.prepare(
					`INSERT INTO teams (
					id, org_id, slug, name, description, parent_team_id,
					created_by_user_id, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
				)
				.bind(
					id,
					input.orgId,
					slug,
					input.name.trim() || slug,
					input.description?.trim() || null,
					input.createdByUserId,
					now,
					now,
				),
			bumpAccessEpochStatement(input.db, input.orgId),
		],
		event: {
			orgId: input.orgId,
			action: 'team.created',
			resourceType: 'team',
			resourceId: id,
			details: { slug },
		},
	})
	return { id, slug }
}

export async function addTeamMember(input: {
	db: D1Database
	orgId: string
	teamId: string
	userId: string
	addedByUserId: string
	audit: OrgAuditWriter
}) {
	const membership = await input.db
		.prepare(
			`SELECT user_id FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.orgId, input.userId)
		.first<{ user_id: string }>()
	if (!membership) {
		throw new Error('Team members must be live members of the org.')
	}
	const { statements, alreadyLive, event } = await planTeamMember(input)
	if (alreadyLive) {
		await runBatch(input.db, statements)
		return
	}
	await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		statements,
		event,
	})
}

async function planTeamMember(
	input: Omit<Parameters<typeof addTeamMember>[0], 'audit'>,
) {
	const team = await input.db
		.prepare(
			`SELECT id FROM teams
			 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.teamId, input.orgId)
		.first<{ id: string }>()
	if (!team) throw new McpCallerError('Team was not found in this org.')
	const alreadyLive = await input.db
		.prepare(
			`SELECT 1 AS ok FROM team_members
			 WHERE team_id = ? AND user_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.teamId, input.userId)
		.first<{ ok: number }>()
	const now = new Date().toISOString()
	const memberStatements = [
		input.db
			.prepare(
				`INSERT INTO team_members (team_id, user_id, added_by_user_id, created_at)
				 VALUES (?, ?, ?, ?)
				 ON CONFLICT(team_id, user_id) DO UPDATE SET
				   deleted_at = NULL,
				   added_by_user_id = excluded.added_by_user_id,
				   created_at = excluded.created_at`,
			)
			.bind(input.teamId, input.userId, input.addedByUserId, now),
		bumpAccessEpochStatement(input.db, input.orgId),
	]
	return {
		alreadyLive,
		statements: memberStatements,
		event: {
			orgId: input.orgId,
			action: 'team.member_added',
			resourceType: 'team',
			resourceId: input.teamId,
			targetUserId: input.userId,
		},
	}
}

export async function removeTeamMember(input: {
	db: D1Database
	orgId: string
	teamId: string
	userId: string
	audit: OrgAuditWriter
}) {
	const team = await input.db
		.prepare(
			`SELECT id FROM teams
			 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.teamId, input.orgId)
		.first<{ id: string }>()
	if (!team) throw new McpCallerError('Team was not found in this org.')
	const liveMember = await input.db
		.prepare(
			`SELECT 1 AS ok FROM team_members
			 WHERE team_id = ? AND user_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.teamId, input.userId)
		.first<{ ok: number }>()
	if (!liveMember) return
	const now = new Date().toISOString()
	await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		statements: [
			input.db
				.prepare(
					`UPDATE team_members
					 SET deleted_at = ?
					 WHERE team_id = ? AND user_id = ? AND deleted_at IS NULL`,
				)
				.bind(now, input.teamId, input.userId),
			bumpAccessEpochStatement(input.db, input.orgId),
		],
		event: {
			orgId: input.orgId,
			action: 'team.member_removed',
			resourceType: 'team',
			resourceId: input.teamId,
			targetUserId: input.userId,
		},
	})
}

/**
 * Soft-deletes a team. Its grant rows and seats stay for history; every access
 * lookup joins live teams only, so they stop granting at once. Returns the
 * people who held a live seat so callers can end their leases.
 */
export async function deleteTeam(input: {
	db: D1Database
	orgId: string
	teamId: string
	audit: OrgAuditWriter
}) {
	const team = await input.db
		.prepare(
			`SELECT id, slug FROM teams
			 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.teamId, input.orgId)
		.first<{ id: string; slug: string }>()
	if (!team) throw new McpCallerError('Team was not found in this org.')
	const seats = await input.db
		.prepare(
			`SELECT user_id FROM team_members
			 WHERE team_id = ? AND deleted_at IS NULL`,
		)
		.bind(team.id)
		.all<{ user_id: string }>()
	const memberUserIds = (seats.results ?? []).map((row) => row.user_id)
	const now = new Date().toISOString()
	await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		statements: [
			input.db
				.prepare(
					`UPDATE teams
					 SET deleted_at = ?, updated_at = ?
					 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
				)
				.bind(now, now, team.id, input.orgId),
			bumpAccessEpochStatement(input.db, input.orgId),
		],
		event: {
			orgId: input.orgId,
			action: 'team.deleted',
			resourceType: 'team',
			resourceId: team.id,
			details: { slug: team.slug, member_count: memberUserIds.length },
		},
	})
	return { id: team.id, slug: team.slug, memberUserIds }
}

function grantFamilyOf(
	resourceType: GrantResourceType,
): OrgResourceType | 'org' {
	if (resourceType === 'credential') {
		throw new Error('A credential grant needs its permission family.')
	}
	return resourceType
}

/** Prepare the grant and epoch writes, audit event, and resulting grant without committing them. */
export async function planGrantUpsert(input: {
	db: D1Database
	orgId: string
	resourceType: GrantResourceType
	resourceId: string
	/**
	 * The permission family presets and checklists resolve against. Required
	 * for a credential (its kind decides `secret` or `integration`); every
	 * other resource type is its own family.
	 */
	family?: OrgResourceType | 'org'
	subject: GrantSubject
	preset: GrantPreset | null
	permissions: ReadonlyArray<OrgPermission> | null
	/**
	 * Permissions added on top of a preset (e.g. `execution_context:command`,
	 * which no preset carries). Each must be grantable on the family.
	 */
	extraPermissions?: ReadonlyArray<OrgPermission>
	/** A partial org grant editor cannot replace Chat permissions it hides. */
	preserveHiddenChat?: boolean
	createdByUserId: string
	/** Defaults to `manual`; a manual write over a `created` grant claims it. */
	origin?: GrantOrigin
	/**
	 * When the grant stops counting (ISO). Null never expires. Omitted keeps
	 * an existing grant's unexpired expiry; rewriting an expired grant starts
	 * it fresh with none.
	 */
	expiresAt?: string | null
	/**
	 * Lets this person or team change or publish the package even while it
	 * has unmappable credentials. Omitted keeps an existing grant's choice.
	 */
	allowUnmappableCredentialChanges?: boolean
}) {
	assertGrantSubjectInOrg(input)
	const origin = input.origin ?? 'manual'
	const family = input.family ?? grantFamilyOf(input.resourceType)
	const permissions = [
		...new Set([
			...resolveGrantPermissions({
				family,
				preset: input.preset,
				permissions: input.permissions,
			}),
			...resolveGrantPermissions({
				family,
				preset: null,
				permissions: input.extraPermissions ?? [],
			}),
		]),
	]
	if (permissions.length === 0) {
		throw new Error('A grant needs at least one permission.')
	}
	const now = new Date().toISOString()
	const table = grantTableForResource(input.resourceType)
	const existing = await input.db
		.prepare(
			`SELECT id, expires_at FROM ${table}
			 WHERE org_id = ?
			   AND resource_type = ?
			   AND resource_id = ?
			   AND subject_type = ?
			   AND subject_id = ?
			   AND deleted_at IS NULL`,
		)
		.bind(
			input.orgId,
			input.resourceType,
			input.resourceId,
			input.subject.type,
			input.subject.id,
		)
		.first<{ id: string; expires_at: string | null }>()
	const grantId = existing?.id ?? crypto.randomUUID()
	const keptExpiry =
		existing?.expires_at && existing.expires_at > now
			? existing.expires_at
			: null
	const expiresAt = input.expiresAt === undefined ? keptExpiry : input.expiresAt
	const retained: Array<OrgPermission> = []
	if (
		input.preserveHiddenChat &&
		input.resourceType === 'org' &&
		existing &&
		(!existing.expires_at || keptExpiry)
	) {
		const held = await input.db
			.prepare(
				`SELECT permission FROM grant_permissions WHERE grant_id = ?
			 AND permission IN (SELECT value FROM json_each(?))`,
			)
			.bind(grantId, JSON.stringify(chatCreationPermissions))
			.all<{ permission: OrgPermission }>()
		for (const { permission } of held.results) {
			if (!permissions.includes(permission)) retained.push(permission)
		}
		if (retained.length && expiresAt !== keptExpiry)
			throw new McpCallerError(
				'This grant includes hidden Chat permissions. Enable Chat to change the shared expiry.',
			)
	}
	const statements: Array<D1PreparedStatement> = []
	if (existing) {
		statements.push(
			input.db
				.prepare(
					`UPDATE ${table}
					 SET preset = ?, updated_at = ?, created_by_user_id = ?, origin = ?,
					     expires_at = ?
					 WHERE id = ? AND org_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(
					input.preset,
					now,
					input.createdByUserId,
					origin,
					expiresAt,
					grantId,
					input.orgId,
				),
			// Leave hidden rows in place. Re-inserting a stale read could
			// resurrect a permission that another editor just revoked.
			retained.length
				? input.db
						.prepare(`DELETE FROM grant_permissions WHERE grant_id = ?
					AND permission NOT IN (SELECT value FROM json_each(?))`)
						.bind(grantId, JSON.stringify(retained))
				: input.db
						.prepare(`DELETE FROM grant_permissions WHERE grant_id = ?`)
						.bind(grantId),
		)
	} else {
		statements.push(
			input.db
				.prepare(
					`INSERT INTO ${table} (
						id, org_id, resource_type, resource_id, subject_type, subject_id,
						preset, created_by_user_id, created_at, updated_at, origin, expires_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.bind(
					grantId,
					input.orgId,
					input.resourceType,
					input.resourceId,
					input.subject.type,
					input.subject.id,
					input.preset,
					input.createdByUserId,
					now,
					now,
					origin,
					expiresAt,
				),
		)
	}
	if (input.allowUnmappableCredentialChanges !== undefined) {
		statements.push(
			input.db
				.prepare(
					`UPDATE ${table} SET allow_unmappable_credential_changes = ?
					 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
				)
				.bind(
					input.allowUnmappableCredentialChanges ? 1 : 0,
					grantId,
					input.orgId,
				),
		)
	}
	statements.push(
		...grantPermissionsStatements(input.db, grantId, permissions, {
			orgId: input.orgId,
		}),
	)
	permissions.push(...retained)
	const event: OrgAuditOutboxEvent = {
		orgId: input.orgId,
		action: existing ? 'grant.updated' : 'grant.created',
		resourceType: input.resourceType,
		resourceId: input.resourceId,
		targetUserId: input.subject.type === 'user' ? input.subject.id : null,
		details: {
			grantId,
			subjectType: input.subject.type,
			subjectId: input.subject.id,
			preset: input.preset,
			permissions,
			origin,
			expiresAt,
			...(input.allowUnmappableCredentialChanges === undefined
				? {}
				: {
						allowUnmappableCredentialChanges:
							input.allowUnmappableCredentialChanges,
					}),
		},
	}
	return { statements, event, grant: { id: grantId, permissions, expiresAt } }
}

export async function upsertGrant(
	input: Parameters<typeof planGrantUpsert>[0] & { audit: OrgAuditWriter },
) {
	const { statements, event, grant } = await planGrantUpsert(input)
	await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		statements,
		event,
	})
	return grant
}

export async function softDeleteGrant(input: {
	db: D1Database
	orgId: string
	grantId: string
	audit: OrgAuditWriter
}) {
	const now = new Date().toISOString()
	const existing = await input.db
		.prepare(
			`SELECT id, resource_type, resource_id, subject_type, subject_id
			 FROM all_grants
			 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.grantId, input.orgId)
		.first<{
			id: string
			resource_type: string
			resource_id: string
			subject_type: string
			subject_id: string
		}>()
	if (!existing) throw new McpCallerError('Grant was not found in this org.')
	// The guarded UPDATE runs last so a concurrent revoke that already deleted
	// the grant changes zero rows here and neither reports success nor audits.
	const { changed } = await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		onlyIfChanged: true,
		statements: [
			bumpAccessEpochStatement(input.db, input.orgId),
			input.db
				.prepare(
					`UPDATE ${grantTableForResource(existing.resource_type)}
				 SET deleted_at = ?, updated_at = ?
				 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
				)
				.bind(now, now, input.grantId, input.orgId),
		],
		event: {
			orgId: input.orgId,
			action: 'grant.revoked',
			resourceType: existing.resource_type,
			resourceId: existing.resource_id,
			targetUserId:
				existing.subject_type === 'user' ? existing.subject_id : null,
			details: {
				grantId: input.grantId,
				subjectType: existing.subject_type,
				subjectId: existing.subject_id,
			},
		},
	})
	if (!changed) throw new McpCallerError('Grant was not found in this org.')
}

export async function updateOrgMemberRole(input: {
	db: D1Database
	orgId: string
	userId: string
	role: OrgRole
	/**
	 * When demoting an Owner, fold the last-Owner guard into the UPDATE so two
	 * concurrent demotions cannot both succeed and leave zero Owners.
	 */
	protectLastOwner?: boolean
	audit: OrgAuditWriter
}) {
	const before = await input.db
		.prepare(
			`SELECT role FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.orgId, input.userId)
		.first<{ role: OrgRole }>()
	const guardSeat = isSeatRole(input.role)
	const statement = input.protectLastOwner
		? input.db
				.prepare(
					`UPDATE org_memberships
					 SET role = ?
					 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL
					   AND role = 'owner'
					   AND (
					     SELECT COUNT(*) FROM org_memberships
					     WHERE org_id = ? AND role = 'owner' AND deleted_at IS NULL
					   ) > 1`,
				)
				.bind(input.role, input.orgId, input.userId, input.orgId)
		: input.db
				.prepare(
					`UPDATE org_memberships
					 SET role = ?
					 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL${guardSeat ? seatRoleOrCompedSeatAvailableSql() : ''}`,
				)
				.bind(
					input.role,
					input.orgId,
					input.userId,
					...(guardSeat ? [input.orgId] : []),
				)
	const results = await runBatch(input.db, [
		statement,
		bumpAccessEpochStatement(input.db, input.orgId),
	])
	if (!changesOf(results[0])) {
		if (guardSeat && !input.protectLastOwner) {
			const current = await input.db
				.prepare(
					`SELECT role FROM org_memberships
					 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
				)
				.bind(input.orgId, input.userId)
				.first<{ role: OrgRole }>()
			if (current && !isSeatRole(current.role)) {
				await throwIfCompedSeatCapFull(input.db, input.orgId)
			}
		}
		throw new Error(
			input.protectLastOwner
				? 'The last Owner cannot be demoted.'
				: 'That person is not a member of this organization.',
		)
	}
	if (before?.role === input.role) return
	await recordOrgAuditEvent(input.audit, {
		orgId: input.orgId,
		action: 'member.role_changed',
		targetUserId: input.userId,
		details: { role: input.role, previousRole: before?.role ?? null },
	})
}

/**
 * The slug failed format, reserved-name, or shared-namespace claim validation;
 * message is user-facing (same reserved copy as username signup).
 */
export class OrgSlugValidationError extends Error {}

export async function createOrg(input: {
	db: D1Database
	env: Pick<Env, 'BUNDLE_ARTIFACTS_KV'>
	slug: string
	displayName?: string | null
	/** Who sees `/@slug`. Team orgs default to public. */
	profileVisibility?: OrgProfileVisibility
	createdByUserId: string
	audit: OrgAuditWriter
}) {
	const slug = normalizeUsername(input.slug)
	const profileVisibility = input.profileVisibility ?? 'public'
	const claim = await getOrgHandleClaim(slug, input.db, input.env, {
		isSiteAdmin: () => isActiveSiteAdmin(input.db, input.createdByUserId),
	})
	if (claim.error) throw new OrgSlugValidationError(claim.error)
	const orgId = mintPersonId()
	const now = new Date().toISOString()
	// New orgs start free. The two-free-org cap is checked inside the insert
	// itself so two concurrent creates cannot both pass a separate precheck;
	// the dependent rows only insert when the org row did.
	const results = await runBatch(input.db, [
		input.db
			.prepare(
				`INSERT INTO orgs (
					id, slug, display_name, profile_visibility, plan, entitlement_ladder,
					stripe_credits_eligible, admin_credits_eligible,
					signup_welcome_credits_pending, access_epoch,
					created_by_user_id, created_at, updated_at
				)
				SELECT ?, ?, ?, ?, 'free', 'public', 0, 0, 0, 0, ?, ?, ?
				WHERE (${liveFreeOwnedOrgCountSql}) < ?`,
			)
			.bind(
				orgId,
				slug,
				input.displayName?.trim() || slug,
				profileVisibility,
				input.createdByUserId,
				now,
				now,
				input.createdByUserId,
				MAX_FREE_ORGS_PER_USER,
			),
		input.db
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 SELECT ?, ?, 'owner', ?
				 WHERE EXISTS (SELECT 1 FROM orgs WHERE id = ?)`,
			)
			.bind(orgId, input.createdByUserId, now, orgId),
		input.db
			.prepare(
				`INSERT INTO handles (handle, user_id, org_id, created_at)
				 SELECT ?, NULL, ?, ?
				 WHERE EXISTS (SELECT 1 FROM orgs WHERE id = ?)`,
			)
			.bind(slug, orgId, now, orgId),
	])
	if (changesOf(results[0]) === 0) {
		throw new FreeOrgLimitError(FREE_ORG_LIMIT_MESSAGE)
	}
	await recordOrgAuditEvent(input.audit, {
		orgId,
		action: 'org.created',
		details: { slug, profile_visibility: profileVisibility },
	})
	if (claim.bypassedChecks.length > 0) {
		await recordOrgAuditEvent(input.audit, {
			orgId,
			action: 'org.name_policy_bypassed',
			targetUserId: input.createdByUserId,
			details: {
				slug,
				surface: 'org_create',
				site_admin_user_id: input.createdByUserId,
				bypassed_checks: claim.bypassedChecks,
			},
		})
	}
	return { id: orgId, slug, profileVisibility }
}

export type InviteKind = 'membership' | 'grant'

export async function createInvite(input: {
	db: D1Database
	orgId: string
	kind: InviteKind
	role?: OrgRole | null
	teamIds?: ReadonlyArray<string> | null
	stagedGrants?: ReadonlyArray<StagedInviteGrant>
	resourceType?: GrantResourceType | null
	resourceId?: string | null
	preset?: GrantPreset | null
	permissions?: ReadonlyArray<OrgPermission> | null
	inviteeEmail?: string | null
	inviteeUsername?: string | null
	invitedByUserId: string
	expiresAt?: string
	tokenHash: string
	audit: OrgAuditWriter
}) {
	if (!input.inviteeEmail && !input.inviteeUsername) {
		throw new Error('An invite needs an invitee email or username.')
	}
	if (input.kind === 'membership' && isSeatRole(input.role ?? 'member')) {
		await throwIfCompedSeatCapFull(input.db, input.orgId)
	}
	const id = crypto.randomUUID()
	const now = new Date().toISOString()
	const expiresAt =
		input.expiresAt ??
		new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
	await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		statements: [
			input.db
				.prepare(
					`INSERT INTO invites (
					id, org_id, kind, role, team_ids_json, staged_grants_json,
					resource_type, resource_id, permissions_json, preset,
					invitee_email, invitee_username, token_hash, status,
					invited_by_user_id, expires_at, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
				)
				.bind(
					id,
					input.orgId,
					input.kind,
					input.role ?? null,
					input.teamIds ? JSON.stringify(input.teamIds) : null,
					input.stagedGrants?.length
						? JSON.stringify(input.stagedGrants)
						: null,
					input.resourceType ?? null,
					input.resourceId ?? null,
					input.permissions ? JSON.stringify(input.permissions) : null,
					input.preset ?? null,
					input.inviteeEmail?.trim().toLowerCase() || null,
					input.inviteeUsername
						? normalizeUsername(input.inviteeUsername)?.toLowerCase() || null
						: null,
					input.tokenHash,
					input.invitedByUserId,
					expiresAt,
					now,
				),
		],
		event: {
			orgId: input.orgId,
			action: 'invite.created',
			resourceType: 'invite',
			resourceId: id,
			details: {
				kind: input.kind,
				role: input.role ?? null,
				resourceType: input.resourceType ?? null,
				resourceId: input.resourceId ?? null,
				expiresAt,
			},
		},
	})
	return { id, expiresAt }
}

export async function updatePendingInvite(input: {
	db: D1Database
	orgId: string
	inviteId: string
	expectedRole?: OrgRole | null
	expectedStagedGrants?: ReadonlyArray<StoredStagedInviteGrant>
	role?: OrgRole
	roleAuthorizedByUserId?: string
	teamIds?: ReadonlyArray<string>
	stagedGrants?: ReadonlyArray<StoredStagedInviteGrant>
	audit: OrgAuditWriter
}) {
	const { changed } = await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		onlyIfChanged: true,
		statements: [
			input.db
				.prepare(
					`UPDATE invites
				 SET role = COALESCE(?, role),
				     role_authorized_by_user_id = COALESCE(?, role_authorized_by_user_id),
				     team_ids_json = COALESCE(?, team_ids_json),
				     staged_grants_json = COALESCE(?, staged_grants_json)
				 WHERE id = ? AND org_id = ? AND kind = 'membership' AND status = 'pending'
				   AND expires_at > ? AND (? = 0 OR role IS ?)
				   AND (? IS NULL OR json(COALESCE(staged_grants_json, '[]')) = ?)`,
				)
				.bind(
					input.role ?? null,
					input.roleAuthorizedByUserId ?? null,
					input.teamIds === undefined ? null : JSON.stringify(input.teamIds),
					input.stagedGrants === undefined
						? null
						: JSON.stringify(input.stagedGrants),
					input.inviteId,
					input.orgId,
					new Date().toISOString(),
					Number(input.expectedRole !== undefined),
					input.expectedRole ?? null,
					input.expectedStagedGrants === undefined
						? null
						: JSON.stringify(input.expectedStagedGrants),
					input.expectedStagedGrants === undefined
						? null
						: JSON.stringify(input.expectedStagedGrants),
				),
		],
		event: {
			orgId: input.orgId,
			action: 'invite.updated',
			resourceType: 'invite',
			resourceId: input.inviteId,
			details: {
				role: input.role,
				teamIds: input.teamIds,
				stagedGrantCount: input.stagedGrants?.length,
			},
		},
	})
	return changed
}

export type GrantView = {
	id: string
	orgId: string
	resourceType: string
	resourceId: string
	subjectType: GrantSubjectType
	subjectId: string
	preset: string | null
	permissions: Array<string>
	createdByUserId: string
	createdAt: string
	updatedAt: string
	/** Null never expires. Listings include expired grants until revoked. */
	expiresAt: string | null
	/** The owner let this subject change the package despite unmappable credentials. */
	allowUnmappableCredentialChanges: boolean
}

type GrantJoinRow = {
	id: string
	org_id: string
	resource_type: string
	resource_id: string
	subject_type: string
	subject_id: string
	preset: string | null
	created_by_user_id: string
	created_at: string
	updated_at: string
	expires_at: string | null
	allow_unmappable_credential_changes?: number | null
	permission: string | null
}

function groupGrantRows(rows: ReadonlyArray<GrantJoinRow>): Array<GrantView> {
	const byId = new Map<string, GrantView>()
	for (const row of rows) {
		let grant = byId.get(row.id)
		if (!grant) {
			const subjectType = isGrantSubjectType(row.subject_type)
				? row.subject_type
				: null
			if (!subjectType) {
				throw new Error(`Grant ${row.id} has subject type ${row.subject_type}.`)
			}
			grant = {
				id: row.id,
				orgId: row.org_id,
				resourceType: row.resource_type,
				resourceId: row.resource_id,
				subjectType,
				subjectId: row.subject_id,
				preset: row.preset,
				permissions: [],
				createdByUserId: row.created_by_user_id,
				createdAt: row.created_at,
				updatedAt: row.updated_at,
				expiresAt: row.expires_at ?? null,
				allowUnmappableCredentialChanges:
					row.allow_unmappable_credential_changes === 1,
			}
			byId.set(row.id, grant)
		}
		if (row.permission) grant.permissions.push(row.permission)
	}
	for (const grant of byId.values()) {
		grant.permissions = readStoredOrgPermissions(grant.permissions).sort()
	}
	return [...byId.values()]
}

export async function listGrants(input: {
	db: D1Database
	orgId: string
	grantId?: string | null
	resourceType?: string | null
	resourceId?: string | null
	subjectType?: GrantSubjectType | null
	subjectId?: string | null
}): Promise<Array<GrantView>> {
	// Profile grants (subject_type 'profile') are not listed with person grants.
	const where = [
		'g.org_id = ?',
		`g.subject_type IN (${grantSubjectTypes.map((type) => `'${type}'`).join(', ')})`,
	]
	const params: Array<string> = [input.orgId]
	if (input.grantId) {
		where.push('g.id = ?')
		params.push(input.grantId)
	}
	if (input.resourceType) {
		where.push('g.resource_type = ?')
		params.push(input.resourceType)
	}
	if (input.resourceId) {
		where.push('g.resource_id = ?')
		params.push(input.resourceId)
	}
	if (input.subjectType) {
		where.push('g.subject_type = ?')
		params.push(input.subjectType)
	}
	if (input.subjectId) {
		where.push('g.subject_id = ?')
		params.push(input.subjectId)
	}
	const result = await input.db
		.prepare(
			`SELECT g.id AS id,
			        g.org_id AS org_id,
			        g.resource_type AS resource_type,
			        g.resource_id AS resource_id,
			        g.subject_type AS subject_type,
			        g.subject_id AS subject_id,
			        g.preset AS preset,
			        g.created_by_user_id AS created_by_user_id,
			        g.created_at AS created_at,
			        g.updated_at AS updated_at,
			        g.expires_at AS expires_at,
			        g.allow_unmappable_credential_changes AS allow_unmappable_credential_changes,
			        gp.permission AS permission
			 FROM all_grants g
			 LEFT JOIN grant_permissions gp ON gp.grant_id = g.id
			 WHERE ${where.join(' AND ')}${andLiveDeletedAtSql('g')}
			 ORDER BY g.created_at ASC, g.id ASC, gp.permission ASC`,
		)
		.bind(...params)
		.all<GrantJoinRow>()
	return groupGrantRows(result.results ?? [])
}

export async function getGrantById(input: {
	db: D1Database
	orgId: string
	grantId: string
}) {
	const grants = await listGrants({
		db: input.db,
		orgId: input.orgId,
		grantId: input.grantId,
	})
	return grants[0] ?? null
}

export async function addOrgMember(input: {
	db: D1Database
	orgId: string
	userId: string
	role: OrgRole
	invitedByUserId: string
	audit: OrgAuditWriter
}) {
	const { statements, alreadyLive, event } = await planOrgMember(input)
	if (alreadyLive) {
		await runBatch(input.db, statements)
		return
	}
	const result = await runAppDbBatchWithOrgAudit({
		appDb: input.db,
		audit: input.audit,
		statements,
		onlyIfChanged: true,
		event,
	})
	if (!result.changed) {
		await throwIfCompedSeatCapFull(input.db, input.orgId)
		throw new Error('That person could not be added to this organization.')
	}
}

async function planOrgMember(
	input: Omit<Parameters<typeof addOrgMember>[0], 'audit'>,
) {
	const alreadyLive = await input.db
		.prepare(
			`SELECT 1 AS ok FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.orgId, input.userId)
		.first<{ ok: number }>()
	const now = new Date().toISOString()
	const guardSeat = !alreadyLive && isSeatRole(input.role)
	const membershipStatements = [
		bumpAccessEpochStatement(input.db, input.orgId),
		input.db
			.prepare(
				`INSERT INTO org_memberships (
					org_id, user_id, role, invited_by_user_id, created_at
				) SELECT ?, ?, ?, ?, ?
				WHERE 1${guardSeat ? compedSeatAvailableSql() : ''}
				ON CONFLICT(org_id, user_id) DO UPDATE SET
					deleted_at = NULL,
					invited_by_user_id = excluded.invited_by_user_id,
					role = CASE
						WHEN org_memberships.deleted_at IS NULL THEN org_memberships.role
						ELSE excluded.role
					END`,
			)
			.bind(
				input.orgId,
				input.userId,
				input.role,
				input.invitedByUserId,
				now,
				...(guardSeat ? [input.orgId] : []),
			),
	]
	return {
		alreadyLive,
		statements: membershipStatements,
		event: {
			orgId: input.orgId,
			action: 'member.added',
			targetUserId: input.userId,
			details: { role: input.role },
		},
	}
}

/** `AND NOT` the comped seat cap is full; binds the org id once. */
const compedSeatCapNotFullSql = () => `NOT EXISTS (
		SELECT 1 FROM orgs seat_o
		WHERE seat_o.id = ? AND ${compedSeatCapFullSql('seat_o')}
	)`

const compedSeatAvailableSql = () => `
	AND ${compedSeatCapNotFullSql()}`

/** Role changes into a seat pass when the row already holds a seat. */
const seatRoleOrCompedSeatAvailableSql = () => `
	AND (role IN ('owner', 'admin', 'member') OR ${compedSeatCapNotFullSql()})`

async function throwIfCompedSeatCapFull(db: D1Database, orgId: string) {
	const cap = await readFullCompedSeatCap(db, orgId)
	if (cap !== null) throw new CompedSeatLimitError(cap)
}

export type StoredInvite = {
	id: string
	orgId: string
	kind: InviteKind
	role: OrgRole | null
	teamIds: Array<string>
	stagedGrants: Array<StoredStagedInviteGrant>
	roleAuthorizedByUserId: string | null
	resourceType: GrantResourceType | null
	resourceId: string | null
	permissions: Array<OrgPermission> | null
	preset: GrantPreset | null
	inviteeEmail: string | null
	inviteeUsername: string | null
	tokenHash: string
	status: InviteStatus
	invitedByUserId: string
	expiresAt: string
	createdAt: string
}

type InviteRow = {
	id: string
	org_id: string
	kind: string
	role: string | null
	team_ids_json: string | null
	staged_grants_json: string | null
	role_authorized_by_user_id: string | null
	resource_type: string | null
	resource_id: string | null
	permissions_json: string | null
	preset: string | null
	invitee_email: string | null
	invitee_username: string | null
	token_hash: string
	status: string
	invited_by_user_id: string
	expires_at: string
	created_at: string
}

export function parseJsonStringList(value: string | null, label: string) {
	if (!value) return []
	let parsed: unknown
	try {
		parsed = JSON.parse(value)
	} catch (error) {
		throw new Error(`${label} is not valid JSON.`, { cause: error })
	}
	if (
		!Array.isArray(parsed) ||
		parsed.some((entry) => typeof entry !== 'string')
	) {
		throw new Error(`${label} must be a list of strings.`)
	}
	return parsed as Array<string>
}

export function parseStagedInviteGrants(
	value: string | null,
): Array<StoredStagedInviteGrant> {
	return value ? (JSON.parse(value) as Array<StoredStagedInviteGrant>) : []
}

function parseStoredInvite(row: InviteRow): StoredInvite {
	if (row.kind !== 'membership' && row.kind !== 'grant') {
		throw new Error(`Invite ${row.id} has kind ${row.kind}.`)
	}
	const status = parseState(inviteState, row.status)
	const role = row.role
	if (role !== null && !isOrgRole(role)) {
		throw new Error(`Invite ${row.id} has role ${role}.`)
	}
	const preset = row.preset
	if (preset !== null && !isGrantPreset(preset)) {
		throw new Error(`Invite ${row.id} has preset ${preset}.`)
	}
	const resourceType = row.resource_type
	if (resourceType !== null && !isGrantResourceType(resourceType)) {
		throw new Error(`Invite ${row.id} has resource type ${resourceType}.`)
	}
	const permissionValues = row.permissions_json
		? parseJsonStringList(row.permissions_json, `Invite ${row.id} permissions`)
		: null
	const permissions = permissionValues
		? readStoredOrgPermissions(permissionValues)
		: null
	return {
		id: row.id,
		orgId: row.org_id,
		kind: row.kind,
		role,
		teamIds: parseJsonStringList(row.team_ids_json, `Invite ${row.id} teams`),
		stagedGrants: parseStagedInviteGrants(row.staged_grants_json),
		roleAuthorizedByUserId: row.role_authorized_by_user_id,
		resourceType,
		resourceId: row.resource_id,
		permissions,
		preset,
		inviteeEmail: row.invitee_email,
		inviteeUsername: row.invitee_username,
		tokenHash: row.token_hash,
		status,
		invitedByUserId: row.invited_by_user_id,
		expiresAt: row.expires_at,
		createdAt: row.created_at,
	}
}

const inviteSelect = `SELECT id, org_id, kind, role, team_ids_json, staged_grants_json, role_authorized_by_user_id, resource_type,
	resource_id, permissions_json, preset, invitee_email, invitee_username,
	token_hash, status, invited_by_user_id, expires_at, created_at
	FROM invites`

export async function getInviteByTokenHash(db: D1Database, tokenHash: string) {
	const row = await db
		.prepare(`${inviteSelect} WHERE token_hash = ?`)
		.bind(tokenHash)
		.first<InviteRow>()
	return row ? parseStoredInvite(row) : null
}

export async function acceptMembershipInvite(input: {
	db: D1Database
	invite: StoredInvite
	userId: string
	accessEpoch: number
	authorityExpiresAt: string | null
	grants: ReadonlyArray<
		Omit<Parameters<typeof planGrantUpsert>[0], 'db' | 'orgId' | 'subject'>
	>
	audit: OrgAuditWriter
}) {
	const { db, invite, userId, audit } = input
	const role = invite.role ?? 'member'
	const membership = await planOrgMember({
		db,
		orgId: invite.orgId,
		userId,
		role,
		invitedByUserId: invite.invitedByUserId,
	})
	const teams = await Promise.all(
		[...new Set(invite.teamIds)].map((teamId) =>
			planTeamMember({
				db,
				orgId: invite.orgId,
				teamId,
				userId,
				addedByUserId: invite.invitedByUserId,
			}),
		),
	)
	const grants = await Promise.all(
		input.grants.map((grant) =>
			planGrantUpsert({
				...grant,
				db,
				orgId: invite.orgId,
				subject: { type: 'user', id: userId },
			}),
		),
	)
	const now = new Date().toISOString()
	const claim = db
		.prepare(
			`UPDATE invites
		 SET status = 'accepted', accepted_by_user_id = ?, accepted_at = ?
		 WHERE id = ? AND status IN ${inviteDecisionGuard}
		   AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		   AND (? IS NULL OR ? > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		   AND role IS ? AND role_authorized_by_user_id IS ?
		   AND json(COALESCE(team_ids_json, '[]')) = ?
		   AND json(COALESCE(staged_grants_json, '[]')) = ?
		   AND EXISTS (SELECT 1 FROM orgs o
		               WHERE o.id = ? AND o.access_epoch = ?${andActiveOrgSql('o')})`,
		)
		.bind(
			userId,
			now,
			invite.id,
			input.authorityExpiresAt,
			input.authorityExpiresAt,
			invite.role,
			invite.roleAuthorizedByUserId,
			JSON.stringify(invite.teamIds),
			JSON.stringify(invite.stagedGrants),
			invite.orgId,
			input.accessEpoch,
		)
	const requireChanged = db
		.prepare(`SELECT CASE WHEN changes() = 1 THEN 1 ELSE json(?) END`)
		.bind('invite acceptance write was skipped')
	const plans = [
		...(membership.alreadyLive ? [] : [membership.event]),
		...teams.filter((team) => !team.alreadyLive).map((team) => team.event),
		...grants.map((grant) => grant.event),
		{
			orgId: invite.orgId,
			action: 'invite.accepted',
			resourceType: 'invite',
			resourceId: invite.id,
			targetUserId: userId,
			details: { kind: invite.kind },
		},
	].map((event) => planOrgAuditOutbox(audit, event))
	try {
		await db.batch([
			claim,
			requireChanged,
			...membership.statements,
			requireChanged,
			...teams.flatMap((team) => team.statements),
			...grants.flatMap((grant) => grant.statements),
			...plans.map((plan) => orgAuditOutboxInsertStatement(db, plan)),
		])
	} catch (error) {
		if (!(error instanceof Error) || !/malformed JSON/i.test(error.message))
			throw error
		if (!membership.alreadyLive && isSeatRole(role))
			await throwIfCompedSeatCapFull(db, invite.orgId)
		const current = await getInviteById({
			db,
			orgId: invite.orgId,
			inviteId: invite.id,
		})
		if (current?.status === 'pending')
			throw new McpCallerError(
				'This invite or its access changed. Reload it and try again.',
			)
		throw new McpCallerError('This invite is no longer pending.')
	}
	for (const plan of plans)
		await commitOrgAuditOutbox({ ...audit, appDb: db }, plan)
}

export async function getInviteById(input: {
	db: D1Database
	orgId: string
	inviteId: string
}) {
	const row = await input.db
		.prepare(`${inviteSelect} WHERE id = ? AND org_id = ?`)
		.bind(input.inviteId, input.orgId)
		.first<InviteRow>()
	return row ? parseStoredInvite(row) : null
}

/** Any org's invite by id, for the recipient's own accept or decline. */
export async function getInviteByIdAnyOrg(db: D1Database, inviteId: string) {
	const row = await db
		.prepare(`${inviteSelect} WHERE id = ?`)
		.bind(inviteId)
		.first<InviteRow>()
	return row ? parseStoredInvite(row) : null
}

async function setInviteStatus(input: {
	db: D1Database
	inviteId: string
	from: InviteStatus
	to: InviteStatus
	acceptedByUserId?: string | null
}) {
	nextState(inviteState, input.from, {
		type: (() => {
			switch (input.to as string) {
				case 'accepted':
					return 'ACCEPT' as const
				case 'revoked':
					return 'REVOKE' as const
				case 'expired':
					return 'EXPIRE' as const
				default:
					throw new IllegalStateTransitionError(inviteState.id, input.from, {
						type: String(input.to),
					})
			}
		})(),
	})
	const now = new Date().toISOString()
	const result =
		input.to === 'accepted'
			? await input.db
					.prepare(
						`UPDATE invites
						 SET status = 'accepted', accepted_by_user_id = ?, accepted_at = ?
						 WHERE id = ? AND status = ? AND status IN ${inviteDecisionGuard}`,
					)
					.bind(input.acceptedByUserId ?? null, now, input.inviteId, input.from)
					.run()
			: await input.db
					.prepare(
						`UPDATE invites
						 SET status = ?
						 WHERE id = ? AND status = ? AND status IN ${inviteDecisionGuard}`,
					)
					.bind(input.to, input.inviteId, input.from)
					.run()
	return changesOf(result)
}

/**
 * Claims the pending invite. The `invite.accepted` audit event is recorded by
 * the caller once the membership, teams, or grant have been applied.
 */
export async function markInviteAccepted(input: {
	db: D1Database
	inviteId: string
	acceptedByUserId: string
}) {
	const changes = await setInviteStatus({
		db: input.db,
		inviteId: input.inviteId,
		from: 'pending',
		to: 'accepted',
		acceptedByUserId: input.acceptedByUserId,
	})
	if (!changes) throw new Error('Invite could not be accepted.')
}

export async function markInviteRevoked(input: {
	db: D1Database
	orgId: string
	inviteId: string
	audit: OrgAuditWriter
}) {
	const pending = await input.db
		.prepare(`SELECT 1 AS ok FROM invites WHERE id = ? AND status = 'pending'`)
		.bind(input.inviteId)
		.first<{ ok: number }>()
	if (!pending) throw new Error('Only a pending invite can be revoked.')
	const { changed } = await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		onlyIfChanged: true,
		statements: [
			input.db
				.prepare(
					`UPDATE invites
					 SET status = 'revoked'
					 WHERE id = ? AND status IN ${inviteDecisionGuard}`,
				)
				.bind(input.inviteId),
		],
		event: {
			orgId: input.orgId,
			action: 'invite.revoked',
			resourceType: 'invite',
			resourceId: input.inviteId,
		},
	})
	if (!changed) throw new Error('Only a pending invite can be revoked.')
}

/**
 * The recipient declined. An invite has exactly one recipient, so it closes
 * like a revoke; the audit event says who turned it down.
 */
export async function markInviteDeclined(input: {
	db: D1Database
	orgId: string
	inviteId: string
	declinedByUserId: string
	audit: OrgAuditWriter
}) {
	const pending = await input.db
		.prepare(`SELECT 1 AS ok FROM invites WHERE id = ? AND status = 'pending'`)
		.bind(input.inviteId)
		.first<{ ok: number }>()
	if (!pending) throw new Error('Only a pending invite can be declined.')
	const { changed } = await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		onlyIfChanged: true,
		statements: [
			input.db
				.prepare(
					`UPDATE invites
					 SET status = 'revoked'
					 WHERE id = ? AND status IN ${inviteDecisionGuard}`,
				)
				.bind(input.inviteId),
		],
		event: {
			orgId: input.orgId,
			action: 'invite.declined',
			resourceType: 'invite',
			resourceId: input.inviteId,
			targetUserId: input.declinedByUserId,
		},
	})
	if (!changed) throw new Error('Only a pending invite can be declined.')
}

export async function markInviteExpired(input: {
	db: D1Database
	inviteId: string
}) {
	await setInviteStatus({
		db: input.db,
		inviteId: input.inviteId,
		from: 'pending',
		to: 'expired',
	})
}
