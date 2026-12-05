import { orgWideManagePermissions } from '@kody-internal/shared/grant-presets.ts'
import {
	canonicalOrgPermission,
	isOrgGrantResourceType,
	isOrgPermission,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { rolePresets } from '#worker/authorization/access-compile.ts'
import {
	assertCanConfer,
	ConferConflictError,
	type ConferActor,
	type ConferPredicate,
	type ConferProof,
	type ConferResource,
} from '#worker/authorization/assert-can-confer.ts'
import {
	memberCreationFromRow,
	memberCreationGrants,
	type MemberCreationRow,
} from '#worker/authorization/member-creation-permissions.ts'
import { inviteRoleDenial, roleChangeDenial } from './admin-role-rules.ts'

export type AccessEffects = {
	proofs: Array<ConferProof>
	predicates: Array<ConferPredicate>
}

export function orgTarget(
	orgId: string,
): Extract<ConferResource, { type: 'org' }> {
	return { type: 'org', id: orgId, orgId: ownerIdFromStored(orgId) }
}

export function issuerActor(
	env: Env,
	orgId: string,
	personId: string,
): ConferActor {
	const org = orgTarget(orgId).orgId
	const userId = personIdFromStored(personId)
	return {
		env,
		request: {
			org: { id: org, slug: null },
			actor: { userId, username: null },
			attribution: { kind: 'user', userId },
			credential: { kind: 'session', id: null, orgId: org, scopes: null },
			membership: null,
		},
	}
}

async function liveRoleGate(actor: ConferActor) {
	const { request, env } = actor
	const userId = request.actor?.userId
	if (!userId)
		throw new McpCallerError('Sign in to change organization access.')
	const row = await env.APP_DB.prepare(
		'SELECT role FROM org_memberships WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL',
	)
		.bind(request.org.id, userId)
		.first<{ role: OrgRole }>()
	const role = row?.role ?? null
	return {
		role,
		isOwner: role === 'owner',
		isAdmin: role === 'admin',
		predicate: {
			sql: '(SELECT role FROM org_memberships WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL) IS ?',
			binds: [request.org.id, userId, role],
		},
	}
}

const ownerOnlyOrgGrantPermissions: ReadonlySet<OrgPermission> = new Set([
	'org:delete',
	'org:write',
	'member:write',
	'member:delete',
	...orgWideManagePermissions,
])

export async function orgGrantRolePredicates(
	actor: ConferActor,
	permissions: ReadonlyArray<OrgPermission>,
) {
	const restricted = permissions.filter((permission) =>
		ownerOnlyOrgGrantPermissions.has(permission),
	)
	if (!restricted.length) return []
	const gate = await liveRoleGate(actor)
	if (!gate.isOwner && (!gate.isAdmin || restricted.includes('org:delete'))) {
		throw new McpCallerError(
			`Only an Owner can grant ${restricted.join(', ')} on an organization.`,
		)
	}
	return [gate.predicate]
}

async function accessEffectSnapshot(actor: ConferActor) {
	const orgId = actor.request.org.id
	const row = await actor.env.APP_DB.prepare(
		`SELECT access_epoch, members_can_create_packages, members_can_create_credentials
		 FROM orgs WHERE id = ? AND deleted_at IS NULL`,
	)
		.bind(orgId)
		.first<MemberCreationRow & { access_epoch: number }>()
	if (!row) throw new ConferConflictError()
	return {
		memberCreation: memberCreationGrants(memberCreationFromRow(row)),
		predicate: {
			sql: 'EXISTS (SELECT 1 FROM orgs WHERE id = ? AND access_epoch = ? AND deleted_at IS NULL)',
			binds: [orgId, row.access_epoch],
		},
	}
}

export async function proveMembershipEffects(input: {
	actor: ConferActor
	role?: OrgRole
	currentRole?: OrgRole
	teamIds?: ReadonlyArray<string>
	operation: ReadonlyArray<OrgPermission>
}): Promise<AccessEffects> {
	const { actor, role, currentRole, operation } = input
	const org = orgTarget(actor.request.org.id)
	const db = actor.env.APP_DB
	const snapshot = await accessEffectSnapshot(actor)
	const predicates = [snapshot.predicate] as Array<ConferPredicate>
	const entryPermissions = [...operation]
	if (role || input.teamIds?.length) {
		const gate = await liveRoleGate(actor)
		if (!gate.role)
			throw new McpCallerError(
				'Only organization members can change role or team access.',
			)
		const denial = !role
			? null
			: currentRole
				? roleChangeDenial({ actor: gate, currentRole, nextRole: role })
				: inviteRoleDenial({ actor: gate, role })
		if (denial) throw new McpCallerError(denial)
		predicates.push(gate.predicate)
		if (role === 'billing' || currentRole === 'billing')
			entryPermissions.push('billing:write')
	}
	const proofs = [
		await assertCanConfer(
			actor,
			org,
			entryPermissions,
			(role && role !== currentRole) || input.teamIds?.length
				? null
				: 'current',
		),
	]
	if (role && role !== currentRole) {
		proofs.push(
			await assertCanConfer(
				actor,
				org,
				[
					...rolePresets[role],
					...(role === 'member' ? snapshot.memberCreation : []),
				],
				null,
			),
		)
	}
	const resources = new Map<
		string,
		{ resource: ConferResource; permissions: Set<OrgPermission> }
	>()
	for (const teamId of new Set(input.teamIds)) {
		const team = await db
			.prepare(
				'SELECT id FROM teams WHERE id = ? AND org_id = ? AND deleted_at IS NULL',
			)
			.bind(teamId, org.id)
			.first<{ id: string }>()
		if (!team) throw new McpCallerError('Team was not found in this org.')
		predicates.push({
			sql: 'EXISTS (SELECT 1 FROM teams WHERE id = ? AND org_id = ? AND deleted_at IS NULL)',
			binds: [teamId, org.id],
		})
		const rows = await db
			.prepare(
				`SELECT g.resource_type, g.resource_id, gp.permission
			 FROM grants g JOIN grant_permissions gp ON gp.grant_id = g.id
			 WHERE g.org_id = ? AND g.subject_type = 'team' AND g.subject_id = ?
			   AND g.deleted_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > ?)`,
			)
			.bind(org.id, teamId, new Date().toISOString())
			.all<{
				resource_type: string
				resource_id: string
				permission: string
			}>()
		for (const row of rows.results) {
			const permission = canonicalOrgPermission(row.permission)
			if (
				(row.resource_type !== 'org' &&
					!isOrgGrantResourceType(row.resource_type)) ||
				!isOrgPermission(permission)
			)
				continue
			const key = JSON.stringify([row.resource_type, row.resource_id])
			let entry = resources.get(key)
			if (!entry) {
				entry = {
					resource: {
						type: row.resource_type,
						id: row.resource_id,
						orgId: org.orgId,
					},
					permissions: new Set(),
				}
				resources.set(key, entry)
			}
			entry.permissions.add(permission)
		}
	}
	for (const { resource, permissions } of resources.values()) {
		proofs.push(await assertCanConfer(actor, resource, [...permissions], null))
		if (resource.type === 'org')
			predicates.push(
				...(await orgGrantRolePredicates(actor, [...permissions])),
			)
	}
	return { proofs, predicates }
}
