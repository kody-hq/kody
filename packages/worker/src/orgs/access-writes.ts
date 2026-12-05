import {
	IllegalStateTransitionError,
	sqlSourcesOf,
	parseState,
	nextState,
} from '@kody-internal/shared/state-machine.ts'
/**
 * Writes that change org access (memberships, teams, grants, invites) and bump
 * access_epoch in the same D1 batch so the next request recompiles.
 */
import {
	grantPresets,
	resolveGrantPermissions,
	type GrantPreset,
} from '@kody-internal/shared/grant-presets.ts'
import {
	canonicalOrgPermission,
	isOrgPermission,
	storedOrgPermission,
	withoutRetiredOrgPermissions,
	type OrgGrantResourceType,
	type OrgPermission,
	type OrgResourceType,
} from '@kody-internal/shared/org-permissions.ts'
import {
	mintPersonId,
	ownerIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	orgRoles,
	type OrgRole,
} from '@kody-internal/shared/request-context.ts'
import { bumpAccessEpochStatement } from '#worker/authorization/access-compile.ts'
import {
	ConferConflictError,
	assertCanConfer,
	conferBatchGuard,
	rethrowConferConflict,
	type ConferProof,
	type ConferActor,
	type ConferPredicate,
} from '#worker/authorization/assert-can-confer.ts'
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
import { getOrgHandleClaim } from '#worker/orgs/org-handle-claim.ts'
import type { OrgProfileVisibility } from '#worker/orgs/org-public-profile.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	recordOrgAuditEvent,
	runAppDbBatchWithOrgAudit,
	type OrgAuditOutboxEvent,
	type OrgAuditWriter,
} from './org-audit.ts'
import { newOrgPermissionCoverageStatement } from './unified-permission-coverage.ts'
import { inviteState, type InviteStatus } from './invite-state.ts'
import type { MemberAccessReview } from './offboarding.ts'
import {
	orgGrantRolePredicates,
	proveMembershipEffects,
	type AccessEffects,
} from './access-delegation.ts'

export type { InviteStatus } from './invite-state.ts'

const inviteDecisionGuard = sqlSourcesOf(inviteState, 'ACCEPT', ['pending'])

async function runAccessBatchWithAudit(input: {
	db: D1Database
	audit: OrgAuditWriter
	statements: Array<{ run(): Promise<unknown> }>
	event: OrgAuditOutboxEvent
	proofs?: ReadonlyArray<ConferProof>
	predicates?: ReadonlyArray<ConferPredicate>
}) {
	const guard =
		input.proofs && conferBatchGuard(input.db, input.proofs, input.predicates)
	try {
		await runAppDbBatchWithOrgAudit({
			appDb: input.db,
			audit: input.audit,
			statements: guard
				? [...guard.before, ...input.statements, guard.after]
				: input.statements,
			event: input.event,
		})
	} catch (error) {
		rethrowConferConflict(error)
	}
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

export function isGrantSubjectType(value: string): value is GrantSubjectType {
	return (grantSubjectTypes as ReadonlyArray<string>).includes(value)
}

/**
 * Refuses an "everyone in this organization" grant that names another org or
 * sits on the org itself (org-level permissions come from roles and org
 * grants to a person or team, never to everyone).
 */
export class GrantSubjectScopeError extends Error {}

export function assertGrantSubjectInOrg(input: {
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
export const grantOrigins = ['manual', 'created'] as const

export type GrantOrigin = (typeof grantOrigins)[number]

export const grantResourceTypes = [
	'package',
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
	actor?: ConferActor
	audit: OrgAuditWriter
}) {
	const effects =
		input.actor &&
		(await proveMembershipEffects({
			actor: input.actor,
			teamIds: [input.teamId],
			operation: ['team:write'],
		}))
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
	const team = await input.db
		.prepare(
			`SELECT id FROM teams
			 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.teamId, input.orgId)
		.first<{ id: string }>()
	if (!team) throw new Error('Team was not found in this org.')
	const alreadyLive = await input.db
		.prepare(
			'SELECT 1 AS ok FROM team_members WHERE team_id = ? AND user_id = ? AND deleted_at IS NULL',
		)
		.bind(input.teamId, input.userId)
		.first<{ ok: number }>()
	if (alreadyLive) return
	const now = new Date().toISOString()
	await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		proofs: effects?.proofs,
		predicates: effects && [
			...effects.predicates,
			{
				sql: 'EXISTS (SELECT 1 FROM org_memberships WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL)',
				binds: [input.orgId, input.userId],
			},
		],
		statements: [
			teamMemberStatement(
				input.db,
				input.teamId,
				input.userId,
				input.addedByUserId,
				now,
			),
			bumpAccessEpochStatement(input.db, input.orgId),
		],
		event: {
			orgId: input.orgId,
			action: 'team.member_added',
			resourceType: 'team',
			resourceId: input.teamId,
			targetUserId: input.userId,
		},
	})
}

function teamMemberStatement(
	db: D1Database,
	teamId: string,
	userId: string,
	addedBy: string,
	now: string,
) {
	return db
		.prepare(
			`INSERT INTO team_members (team_id, user_id, added_by_user_id, created_at)
				 VALUES (?, ?, ?, ?)
				 ON CONFLICT(team_id, user_id) DO UPDATE SET
				   deleted_at = NULL,
				   added_by_user_id = excluded.added_by_user_id,
				   created_at = excluded.created_at
				 WHERE team_members.deleted_at IS NOT NULL`,
		)
		.bind(teamId, userId, addedBy, now)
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
	if (!team) throw new Error('Team was not found in this org.')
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
	if (!team) throw new Error('Team was not found in this org.')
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

export type GrantWriteInput = {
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
	audit: OrgAuditWriter
}

export type GrantWriteAuthority = {
	actor: ConferActor
	/** Operation/domain checks as applicable; use 'current' for entry authority. */
	proofs: ReadonlyArray<ConferProof>
	predicates?: ReadonlyArray<ConferPredicate>
}

export async function upsertGrant(
	input: GrantWriteInput & {
		authority?: GrantWriteAuthority
		acceptance?: InviteAcceptance
		preserveUnchangedPermissions?: boolean
	},
) {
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
	const existing = await input.db
		.prepare(
			`SELECT id, expires_at, updated_at FROM grants
			 WHERE org_id = ?
			   AND resource_type = ?
			   AND resource_id = ?
			   AND subject_type = ?
			   AND subject_id = ?
			   AND deleted_at IS NULL AND backfill_source IS NULL`,
		)
		.bind(
			input.orgId,
			input.resourceType,
			input.resourceId,
			input.subject.type,
			input.subject.id,
		)
		.first<{ id: string; expires_at: string | null; updated_at: string }>()
	const grantId = existing?.id ?? crypto.randomUUID()
	const keptExpiry =
		existing?.expires_at && existing.expires_at > now
			? existing.expires_at
			: null
	const expiresAt = input.expiresAt === undefined ? keptExpiry : input.expiresAt
	const orgId = ownerIdFromStored(input.orgId)
	const resource = { type: input.resourceType, id: input.resourceId, orgId }
	const proofs = input.authority ? [...input.authority.proofs] : undefined
	const predicates = [...(input.authority?.predicates ?? [])]
	if (input.authority && proofs) {
		const { actor } = input.authority
		const previous = existing
			? (
					await input.db
						.prepare(
							'SELECT permission FROM grant_permissions WHERE grant_id = ?',
						)
						.bind(grantId)
						.all<{ permission: string }>()
				).results
					.map((row) => canonicalOrgPermission(row.permission))
					.filter(isOrgPermission)
			: []
		const conferred = permissions.filter(
			(permission) =>
				!input.preserveUnchangedPermissions ||
				!previous.includes(permission) ||
				(existing?.expires_at != null &&
					(expiresAt == null || expiresAt > existing.expires_at)),
		)
		if (resource.type === 'org')
			predicates.push(...(await orgGrantRolePredicates(actor, conferred)))
		proofs.push(
			await assertCanConfer(actor, resource, conferred, expiresAt, {
				orgCredentialGrant: 'permissions',
			}),
		)
		const revoked = previous.filter(
			(permission) => !permissions.includes(permission),
		)
		if (revoked.length > 0)
			proofs.push(
				await assertCanConfer(actor, resource, revoked, 'current', {
					orgCredentialGrant: 'permissions',
				}),
			)
	}
	const statements: Array<{ run(): Promise<unknown> }> = []
	if (input.acceptance) {
		predicates.push(pendingInvitePredicate(input.acceptance, input.orgId))
		statements.push(acceptInviteStatement(input.db, input.acceptance, now))
	}
	if (existing) {
		statements.push(
			input.db
				.prepare(
					`UPDATE grants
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
			input.db
				.prepare(`DELETE FROM grant_permissions WHERE grant_id = ?`)
				.bind(grantId),
		)
	} else {
		statements.push(
			input.db
				.prepare(
					`INSERT INTO grants (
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
					`UPDATE grants SET allow_unmappable_credential_changes = ?
					 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
				)
				.bind(
					input.allowUnmappableCredentialChanges ? 1 : 0,
					grantId,
					input.orgId,
				),
		)
	}
	for (const permission of permissions) {
		statements.push(
			input.db
				.prepare(
					`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)`,
				)
				.bind(grantId, storedOrgPermission(permission)),
		)
	}
	statements.push(bumpAccessEpochStatement(input.db, input.orgId))
	await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		statements,
		proofs,
		predicates: [
			...predicates,
			...(existing
				? [
						{
							sql: 'EXISTS (SELECT 1 FROM grants WHERE id = ? AND updated_at = ? AND deleted_at IS NULL)',
							binds: [grantId, existing.updated_at],
						},
					]
				: []),
		],
		event: {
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
		},
	})
	return { id: grantId, permissions, expiresAt }
}

export async function softDeleteGrant(input: {
	db: D1Database
	orgId: string
	grantId: string
	audit: OrgAuditWriter
	authority?: GrantWriteAuthority
}) {
	const now = new Date().toISOString()
	const existing = await input.db
		.prepare(
			`SELECT id, resource_type, resource_id, subject_type, subject_id, updated_at
			 FROM grants
			 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.grantId, input.orgId)
		.first<{
			id: string
			resource_type: string
			resource_id: string
			subject_type: string
			subject_id: string
			updated_at: string
		}>()
	if (!existing) throw new Error('Grant was not found in this org.')
	const proofs = input.authority ? [...input.authority.proofs] : undefined
	const predicates = [...(input.authority?.predicates ?? [])]
	if (input.authority && proofs) {
		if (!isGrantResourceType(existing.resource_type)) {
			throw new Error('Unknown grant resource type.')
		}
		const rows = await input.db
			.prepare('SELECT permission FROM grant_permissions WHERE grant_id = ?')
			.bind(input.grantId)
			.all<{ permission: string }>()
		const permissions = rows.results
			.map((row) => canonicalOrgPermission(row.permission))
			.filter(isOrgPermission)
		proofs.push(
			await assertCanConfer(
				input.authority.actor,
				{
					type: existing.resource_type,
					id: existing.resource_id,
					orgId: ownerIdFromStored(input.orgId),
				},
				permissions,
				'current',
				{ orgCredentialGrant: 'permissions' },
			),
		)
	}
	await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
		proofs,
		predicates: [
			...predicates,
			{
				sql: 'EXISTS (SELECT 1 FROM grants WHERE id = ? AND updated_at = ? AND deleted_at IS NULL)',
				binds: [input.grantId, existing.updated_at],
			},
		],
		statements: [
			input.db
				.prepare(
					`UPDATE grants
				 SET deleted_at = ?, updated_at = ?
				 WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
				)
				.bind(now, now, input.grantId, input.orgId),
			bumpAccessEpochStatement(input.db, input.orgId),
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
}

export type TrustedBackfillGrantInput = Pick<
	GrantWriteInput,
	'audit' | 'db' | 'orgId' | 'resourceType' | 'resourceId' | 'createdByUserId'
> & {
	subject: Extract<GrantSubject, { type: 'user' }>
	permissions: ReadonlyArray<OrgPermission>
	backfillSource: 'unified-resource-permissions'
	expectedRole: OrgRole
	expectedEpoch?: number
}

/** Migration-only writer; does not replace a creator or human grant. */
export async function insertBackfillGrant(input: TrustedBackfillGrantInput) {
	if (input.permissions.length === 0 || input.resourceType === 'org') {
		throw new Error(
			'A resource backfill requires concrete resource permissions.',
		)
	}
	const now = new Date().toISOString()
	const id = crypto.randomUUID()
	const permissions = [
		...new Set(input.permissions.map(canonicalOrgPermission)),
	]
	const { changed } = await runAppDbBatchWithOrgAudit({
		appDb: input.db,
		audit: input.audit,
		onlyIfChanged: true,
		statements: [
			input.db
				.prepare(
					`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type,
					subject_id, created_by_user_id, created_at, updated_at, backfill_source)
				SELECT ?1, ?2, ?3, ?4, 'user', ?5, ?6, ?7, ?8, ?9
				WHERE NOT EXISTS (
					SELECT 1 FROM grants
					WHERE org_id = ?2 AND resource_type = ?3 AND resource_id = ?4
						AND subject_type = 'user' AND subject_id = ?5
						AND (backfill_source = ?9 OR (
							?3 = 'credential' AND deleted_at IS NOT NULL AND EXISTS (
								SELECT 1 FROM grant_permissions gp WHERE gp.grant_id = grants.id
								AND gp.permission = ?11
							)
						))
				)
				AND EXISTS (
					SELECT 1 FROM org_memberships WHERE org_id = ?2 AND user_id = ?5
						AND deleted_at IS NULL AND role = ?10
				)
				AND (?12 IS NULL OR EXISTS (
					SELECT 1 FROM orgs o WHERE o.id = ?2 AND o.access_epoch = ?12
						AND NOT EXISTS (
							SELECT 1 FROM unified_permission_schedule_writes w WHERE w.org_id = o.id
						)
						AND NOT EXISTS (
							SELECT 1 FROM unified_permission_coverage c WHERE c.org_id = o.id
								AND c.activated_at IS NOT NULL
						)
				))`,
				)
				.bind(
					id,
					input.orgId,
					input.resourceType,
					input.resourceId,
					input.subject.id,
					input.createdByUserId,
					now,
					now,
					input.backfillSource,
					input.expectedRole,
					storedOrgPermission(permissions[0]!),
					input.expectedEpoch ?? null,
				),
			...permissions.map((permission) =>
				input.db
					.prepare(
						'INSERT INTO grant_permissions (grant_id, permission) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM grants WHERE id = ?1 AND deleted_at IS NULL)',
					)
					.bind(id, storedOrgPermission(permission)),
			),
			bumpAccessEpochStatement(input.db, input.orgId, {
				onlyIfPreviousChanged: true,
			}),
		],
		event: {
			orgId: input.orgId,
			action: 'grant.created',
			resourceType: input.resourceType,
			resourceId: input.resourceId,
			targetUserId: input.subject.id,
			details: {
				grantId: id,
				permissions,
				backfillSource: input.backfillSource,
			},
		},
	})
	return { id, changed }
}

export async function updateOrgMemberRole(input: {
	db: D1Database
	orgId: string
	userId: string
	role: OrgRole
	/** The target role loaded before authorizing the change. */
	expectedRole?: OrgRole
	proofs?: ReadonlyArray<ConferProof>
	predicates?: ReadonlyArray<ConferPredicate>
	/**
	 * When demoting an Owner, fold the last-Owner guard into the UPDATE so two
	 * concurrent demotions cannot both succeed and leave zero Owners.
	 */
	protectLastOwner?: boolean
	accessReview?: MemberAccessReview
	audit: OrgAuditWriter
}) {
	const before =
		input.expectedRole ??
		(
			await input.db
				.prepare(
					`SELECT role FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
				)
				.bind(input.orgId, input.userId)
				.first<{ role: OrgRole }>()
		)?.role
	if (!before)
		throw new Error('That person is not a member of this organization.')
	const guardSeat = isSeatRole(input.role)
	const statement = input.protectLastOwner
		? input.db
				.prepare(
					`UPDATE org_memberships
					 SET role = ?
					 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL
					   AND role = ? AND role = 'owner'
					   AND (
					     SELECT COUNT(*) FROM org_memberships
					     WHERE org_id = ? AND role = 'owner' AND deleted_at IS NULL
					   ) > 1`,
				)
				.bind(input.role, input.orgId, input.userId, before, input.orgId)
		: input.db
				.prepare(
					`UPDATE org_memberships
					 SET role = ?
					 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL
					   AND role = ?${guardSeat ? seatRoleOrCompedSeatAvailableSql : ''}`,
				)
				.bind(
					input.role,
					input.orgId,
					input.userId,
					before,
					...(guardSeat ? [input.orgId] : []),
				)
	const guard =
		input.proofs && conferBatchGuard(input.db, input.proofs, input.predicates)
	const results = await runBatch(input.db, [
		...(guard?.before ?? []),
		statement,
		bumpAccessEpochStatement(input.db, input.orgId, {
			onlyIfPreviousChanged: true,
		}),
		...(guard ? [guard.after] : []),
	]).catch(rethrowConferConflict)
	if (!changesOf(results[guard?.before.length ?? 0])) {
		const current = await input.db
			.prepare(
				`SELECT role FROM org_memberships
				WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
			)
			.bind(input.orgId, input.userId)
			.first<{ role: OrgRole }>()
		if (current && current.role !== before) throw new ConferConflictError()
		if (guardSeat && !input.protectLastOwner) {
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
	if (before === input.role) return
	await recordOrgAuditEvent(input.audit, {
		orgId: input.orgId,
		action: 'member.role_changed',
		targetUserId: input.userId,
		details: {
			role: input.role,
			previousRole: before,
			...(input.accessReview ? { accessReview: input.accessReview } : {}),
		},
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
		newOrgPermissionCoverageStatement(input.db, orgId, now),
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
	resourceType?: GrantResourceType | null
	resourceId?: string | null
	preset?: GrantPreset | null
	permissions?: ReadonlyArray<OrgPermission> | null
	inviteeEmail?: string | null
	inviteeUsername?: string | null
	invitedByUserId: string
	expiresAt?: string
	tokenHash: string
	effects?: AccessEffects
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
		proofs: input.effects?.proofs,
		predicates: input.effects?.predicates,
		statements: [
			input.db
				.prepare(
					`INSERT INTO invites (
					id, org_id, kind, role, team_ids_json,
					resource_type, resource_id, permissions_json, preset,
					invitee_email, invitee_username, token_hash, status,
					invited_by_user_id, expires_at, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
				)
				.bind(
					id,
					input.orgId,
					input.kind,
					input.role ?? null,
					input.teamIds ? JSON.stringify(input.teamIds) : null,
					input.resourceType ?? null,
					input.resourceId ?? null,
					input.permissions
						? JSON.stringify(input.permissions.map(storedOrgPermission))
						: null,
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
	backfillSource?: string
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
	backfill_source?: string | null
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
				...(row.backfill_source ? { backfillSource: row.backfill_source } : {}),
			}
			byId.set(row.id, grant)
		}
		const permission = canonicalOrgPermission(row.permission)
		if (permission && !grant.permissions.includes(permission))
			grant.permissions.push(permission)
	}
	for (const grant of byId.values()) {
		grant.permissions.sort()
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
			        g.backfill_source AS backfill_source,
			        gp.permission AS permission
			 FROM grants g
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
	effects?: AccessEffects
	teamIds?: ReadonlyArray<string>
	acceptance?: InviteAcceptance
	audit: OrgAuditWriter
}) {
	const alreadyLive = await input.db
		.prepare(
			`SELECT 1 AS ok FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.orgId, input.userId)
		.first<{ ok: number }>()
	const now = new Date().toISOString()
	if (input.effects) {
		const { proofs, predicates } = input.effects
		const accepted = input.acceptance
		const seatPredicate = isSeatRole(input.role)
			? [
					{
						sql: `(EXISTS (SELECT 1 FROM org_memberships WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL)
				OR ${compedSeatCapNotFullSql})`,
						binds: [input.orgId, input.userId, input.orgId],
					},
				]
			: []
		await runAccessBatchWithAudit({
			db: input.db,
			audit: input.audit,
			proofs,
			predicates: [
				...predicates,
				...seatPredicate,
				...(accepted ? [pendingInvitePredicate(accepted, input.orgId)] : []),
			],
			statements: [
				...(accepted ? [acceptInviteStatement(input.db, accepted, now)] : []),
				input.db
					.prepare(
						`INSERT INTO org_memberships (org_id, user_id, role, invited_by_user_id, created_at)
					 VALUES (?, ?, ?, ?, ?)
					 ON CONFLICT(org_id, user_id) DO UPDATE SET deleted_at = NULL,
					   invited_by_user_id = excluded.invited_by_user_id, role = excluded.role
					 WHERE org_memberships.deleted_at IS NOT NULL`,
					)
					.bind(
						input.orgId,
						input.userId,
						input.role,
						input.invitedByUserId,
						now,
					),
				...(input.teamIds ?? []).map((teamId) =>
					teamMemberStatement(
						input.db,
						teamId,
						input.userId,
						input.invitedByUserId,
						now,
					),
				),
				bumpAccessEpochStatement(input.db, input.orgId),
			],
			event: {
				orgId: input.orgId,
				action: 'member.added',
				targetUserId: input.userId,
				details: { role: input.role, teamIds: input.teamIds ?? [] },
			},
		})
		return
	}
	const guardSeat = !alreadyLive && isSeatRole(input.role)
	const membershipStatements = [
		bumpAccessEpochStatement(input.db, input.orgId),
		input.db
			.prepare(
				`INSERT INTO org_memberships (
					org_id, user_id, role, invited_by_user_id, created_at
				) SELECT ?, ?, ?, ?, ?
				WHERE 1${guardSeat ? compedSeatAvailableSql : ''}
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
	if (alreadyLive) {
		await runBatch(input.db, membershipStatements)
		return
	}
	const result = await runAppDbBatchWithOrgAudit({
		appDb: input.db,
		audit: input.audit,
		statements: membershipStatements,
		onlyIfChanged: true,
		event: {
			orgId: input.orgId,
			action: 'member.added',
			targetUserId: input.userId,
			details: { role: input.role },
		},
	})
	if (!result.changed) {
		await throwIfCompedSeatCapFull(input.db, input.orgId)
		throw new Error('That person could not be added to this organization.')
	}
}

/** `AND NOT` the comped seat cap is full; binds the org id once. */
const compedSeatCapNotFullSql = `NOT EXISTS (
		SELECT 1 FROM orgs seat_o
		WHERE seat_o.id = ? AND ${compedSeatCapFullSql('seat_o')}
	)`

const compedSeatAvailableSql = `
	AND ${compedSeatCapNotFullSql}`

/** Role changes into a seat pass when the row already holds a seat. */
const seatRoleOrCompedSeatAvailableSql = `
	AND (role IN ('owner', 'admin', 'member') OR ${compedSeatCapNotFullSql})`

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

type InviteAcceptance = {
	inviteId: string
	acceptedByUserId: string
}

function pendingInvitePredicate(
	input: InviteAcceptance,
	orgId: string,
): ConferPredicate {
	return {
		sql: `EXISTS (SELECT 1 FROM invites WHERE id = ? AND org_id = ? AND status = 'pending'
			AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
		binds: [input.inviteId, orgId],
	}
}

function acceptInviteStatement(
	db: D1Database,
	input: InviteAcceptance,
	now: string,
) {
	return db
		.prepare(
			`UPDATE invites SET status = 'accepted', accepted_by_user_id = ?, accepted_at = ?
		 WHERE id = ? AND status = 'pending'`,
		)
		.bind(input.acceptedByUserId, now, input.inviteId)
}

type InviteRow = {
	id: string
	org_id: string
	kind: string
	role: string | null
	team_ids_json: string | null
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

function parseJsonStringList(value: string | null, label: string) {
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
		? withoutRetiredOrgPermissions(permissionValues).map((atom) => {
				const permission = canonicalOrgPermission(atom)
				if (!isOrgPermission(permission)) {
					throw new Error(`Invite ${row.id} has permission ${permission}.`)
				}
				return permission
			})
		: null
	return {
		id: row.id,
		orgId: row.org_id,
		kind: row.kind,
		role,
		teamIds: parseJsonStringList(row.team_ids_json, `Invite ${row.id} teams`),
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

const inviteSelect = `SELECT id, org_id, kind, role, team_ids_json, resource_type,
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
	await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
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
	await runAccessBatchWithAudit({
		db: input.db,
		audit: input.audit,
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
