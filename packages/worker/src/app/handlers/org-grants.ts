import type {
	AuthenticatedAppUser,
	readAuthenticatedAppUser,
} from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	orgHasPermission,
	resolveOrgManagementAccess,
	type ManagedOrg,
} from '#app/org-management-access.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	authorizeGrantRevoke,
	authorizeGrantTarget,
	checkGrantRevokeTarget,
} from '#mcp/capabilities/access/shared.ts'
import type {
	OrgGrantPersonView,
	OrgGrantRevokeResult,
	OrgGrantSubjectView,
	OrgGrantsLoaderData,
	OrgGrantTeamView,
	OrgWideReadSubjectView,
} from '#universal/loader-data.ts'
import {
	AuthorizationError,
	computeEffectivePermissions,
	loadEffectiveFromCompile,
	type EffectivePermissions,
} from '#worker/authorization/authorize.ts'
import {
	assertCanConfer,
	checkConferPermission,
} from '#worker/authorization/assert-can-confer.ts'
import { compileAccessForConfer } from '#worker/authorization/access-compile.ts'
import {
	getGrantById,
	isGrantResourceType,
	listGrants,
	softDeleteGrant,
	upsertGrant,
	type GrantSubject,
} from '#worker/orgs/access-writes.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import {
	listOrgGrantsForView,
	type ListedOrgGrant,
} from '#worker/orgs/org-grants-view.ts'
import { listOrgMembers } from '#worker/orgs/org-members-list.ts'
import { listOutsideCollaborators } from '#worker/orgs/org-collaborators-list.ts'
import { listTeams } from '#worker/orgs/org-teams-list.ts'
import {
	isOrgWideManagePermission,
	isOrgWideReadPermission,
	orgWideManagePermissions,
	orgWideReadPermissions,
} from '@kody-internal/shared/grant-presets.ts'
import {
	isOrgCreatePermission,
	orgCreateAccessOptions,
} from '#universal/org-create-access.ts'
import {
	isOrgPermission,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'

/**
 * Same resource check as grant revoke. Authorization and caller denials mean
 * this viewer cannot revoke the grant; anything else still fails the request.
 */
export async function grantRevokeAllowed(
	env: Env,
	user: AuthenticatedAppUser,
	grant: {
		resourceType: string
		resourceId: string
		permissions: ReadonlyArray<string>
	},
) {
	if (!isGrantResourceType(grant.resourceType)) return false
	try {
		const { authority } = await authorizeGrantRevoke(
			{
				env,
				callerContext: {
					user: user.mcpUser,
					request: user.request,
				},
			},
			grant.resourceType,
			grant.resourceId,
		)
		const permissions = grant.permissions.filter(isOrgPermission)
		const orgId = user.request.org.id
		await assertCanConfer(
			authority.actor,
			{ type: grant.resourceType, id: grant.resourceId, orgId },
			permissions,
			'current',
			{ orgCredentialGrant: 'permissions' },
		)
		return true
	} catch (error) {
		// AuthorizationError is an McpCallerError. Both are denials.
		if (error instanceof McpCallerError) return false
		throw error
	}
}

export async function loadOrgGrantsData(input: {
	env: Env
	user: AuthenticatedAppUser
	org: ManagedOrg
	includeOrgWideAccess?: boolean
}): Promise<OrgGrantsLoaderData> {
	const { env, org, user } = input
	const db = env.APP_DB
	const request = user.request
	const actor = { env, request }
	const [canManage, grants, access, memberCount] = await Promise.all([
		orgHasPermission(env, user, 'member:write'),
		listOrgGrantsForView(db, org.id),
		computeEffectivePermissions(actor),
		countOrgMembers(db, org.id),
	])
	const canOfferOrgWide = canManage && !input.org.personal
	const includeOrgWideAccess =
		canOfferOrgWide && input.includeOrgWideAccess !== false
	const targets = new Map<
		string,
		Promise<Awaited<ReturnType<typeof checkGrantRevokeTarget>>>
	>()
	const [conferable, orgWideSubjects, listedGrants, people, subjects, teams] =
		await Promise.all([
			includeOrgWideAccess
				? listConferableOrgPermissions(actor, org.id, access)
				: [],
			includeOrgWideAccess ? listOrgWideReadSubjects(db, org.id, grants) : [],
			Promise.all(
				grants.map(async (grant) => {
					let canRevoke = false
					if (request.actor && isGrantResourceType(grant.resourceType)) {
						try {
							const key = `${grant.resourceType}:${grant.resourceId}`
							let target = targets.get(key)
							if (!target) {
								target = checkGrantRevokeTarget(
									actor,
									grant.resourceType,
									grant.resourceId,
								)
								targets.set(key, target)
							}
							const { resource, permission } = await target
							const heldResource = {
								type: grant.resourceType,
								id: grant.resourceId,
								orgId: request.org.id,
							}
							canRevoke =
								checkConferPermission(access, resource, permission).allowed &&
								grant.permissions
									.filter(isOrgPermission)
									.every(
										(held) =>
											checkConferPermission(access, heldResource, held).allowed,
									)
						} catch (error) {
							if (!(error instanceof McpCallerError)) throw error
						}
					}
					return { ...grant, canRevoke }
				}),
			),
			canOfferOrgWide ? listGrantPeople(db, org.id) : [],
			listGrantSubjects(db, {
				orgId: org.id,
				grants,
				includeEveryone: canOfferOrgWide,
			}),
			listGrantTeams(db, {
				orgId: org.id,
				grants,
				includeEveryone: canOfferOrgWide,
			}),
		])
	return {
		ok: true,
		org,
		canManage,
		orgWideRead: includeOrgWideAccess
			? { conferable, subjects: orgWideSubjects }
			: null,
		grants: listedGrants,
		people,
		subjects,
		teams,
		memberCount,
	}
}

async function listConferableOrgPermissions(
	actor: Parameters<typeof assertCanConfer>[0],
	orgId: string,
	current: EffectivePermissions,
) {
	const { env, request } = actor
	if (
		!request.actor ||
		orgId !== request.org.id ||
		request.credential.kind === 'api-token'
	)
		return []
	const permanent = await compileAccessForConfer({
		db: env.APP_DB,
		orgId: request.org.id,
		userId: request.actor.userId,
		now: new Date().toISOString(),
		through: null,
	})
	const lasting = await loadEffectiveFromCompile(actor, permanent.through, null)
	const resource = { type: 'org' as const, id: orgId, orgId: request.org.id }
	return [
		...orgWideReadPermissions,
		...orgCreateAccessOptions.map(({ permission }) => permission),
		...orgWideManagePermissions,
	].filter((permission) => {
		const required = isOrgWideManagePermission(permission)
			? [permission, ...orgWideReadsFor([permission])]
			: [permission]
		return required.every(
			(held) =>
				checkConferPermission(current, resource, held).allowed &&
				checkConferPermission(lasting, resource, held).allowed,
		)
	})
}

/** Members of an organization, every role. */
export async function countOrgMembers(db: D1Database, orgId: string) {
	const row = await db
		.prepare(
			`SELECT COUNT(*) AS count FROM org_memberships
			 WHERE org_id = ? AND deleted_at IS NULL`,
		)
		.bind(orgId)
		.first<{ count: number }>()
	return row?.count ?? 0
}

/**
 * Teams for the grouped Grants list. A manager sees every team so they can
 * open its access page; anyone else sees only teams that hold a grant here.
 */
async function listGrantTeams(
	db: D1Database,
	input: {
		orgId: string
		grants: ReadonlyArray<ListedOrgGrant>
		includeEveryone: boolean
	},
): Promise<Array<OrgGrantTeamView>> {
	const granted = new Set(
		input.grants
			.filter((grant) => grant.subjectType === 'team')
			.map((grant) => grant.subjectId),
	)
	if (!input.includeEveryone && granted.size === 0) return []
	const teams = await listTeams(db, input.orgId)
	return teams
		.filter((team) => input.includeEveryone || granted.has(team.id))
		.map((team) => ({
			teamId: team.id,
			slug: team.slug,
			name: team.name,
			memberCount: team.memberCount,
		}))
}

/**
 * People for the grouped Grants list. A manager sees every member and outside
 * collaborator; anyone else sees only people who hold a direct grant here.
 */
async function listGrantSubjects(
	db: D1Database,
	input: {
		orgId: string
		grants: ReadonlyArray<ListedOrgGrant>
		includeEveryone: boolean
	},
): Promise<Array<OrgGrantSubjectView>> {
	const [members, outside] = await Promise.all([
		listOrgMembers(db, input.orgId),
		listOutsideCollaborators(db, input.orgId),
	])
	const granted = new Set(
		input.grants
			.filter((grant) => grant.subjectType === 'user')
			.map((grant) => grant.subjectId),
	)
	const subjects = new Map<string, OrgGrantSubjectView>()
	for (const member of members) {
		subjects.set(member.userId, {
			userId: member.userId,
			label: memberLabel(member),
			kind: 'member',
			role: member.role,
		})
	}
	for (const person of outside) {
		if (subjects.has(person.userId)) continue
		subjects.set(person.userId, {
			userId: person.userId,
			label: memberLabel(person),
			kind: 'collaborator',
			role: null,
		})
	}
	for (const grant of input.grants) {
		if (grant.subjectType !== 'user' || subjects.has(grant.subjectId)) continue
		subjects.set(grant.subjectId, {
			userId: grant.subjectId,
			label: grant.subjectLabel,
			kind: 'collaborator',
			role: null,
		})
	}
	return [...subjects.values()].filter(
		(subject) => input.includeEveryone || granted.has(subject.userId),
	)
}

/** Non-owner members, then outside collaborators, for "Give someone access". */
async function listGrantPeople(
	db: D1Database,
	orgId: string,
): Promise<Array<OrgGrantPersonView>> {
	const [members, outside] = await Promise.all([
		listOrgMembers(db, orgId),
		listOutsideCollaborators(db, orgId),
	])
	return [
		...members
			.filter((member) => member.role !== 'owner')
			.map((member) => ({
				userId: member.userId,
				label: memberLabel(member),
				kind: 'member' as const,
			})),
		...outside.map((person) => ({
			userId: person.userId,
			label: memberLabel(person),
			kind: 'collaborator' as const,
		})),
	]
}

export async function revokeOrganizationGrant({
	request,
	env,
	user,
	orgSlug,
	...fields
}: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	grantId?: unknown
	orgSlug?: string
}) {
	const access = await resolveOrgManagementAccess({
		request,
		orgSlug,
		env,
		user,
		permission: 'member:write',
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}

	const grantId =
		typeof fields.grantId === 'string' ? fields.grantId.trim() : ''
	if (!grantId) {
		return operationResult({ ok: false, error: 'A grant id is required.' }, 400)
	}
	const revoked = await revokeOneGrant({
		env,
		user,
		orgId: access.org.id,
		grantId,
	})
	if (!revoked.ok) {
		return operationResult({ ok: false, error: revoked.error }, revoked.status)
	}
	return operationResult({ ok: true as const })
}

/**
 * Revoke one grant in an organization after the same resource check as
 * `accessRevoke`. The caller has already resolved `member:write`.
 */
async function revokeOneGrant({
	env,
	user,
	orgId,
	grantId,
}: {
	env: Env
	user: AuthenticatedAppUser
	orgId: string
	grantId: string
}): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
	const grant = await getGrantById({ db: env.APP_DB, orgId, grantId })
	if (!grant || !isGrantResourceType(grant.resourceType)) {
		return {
			ok: false,
			error: 'Grant was not found in this organization.',
			status: 400,
		}
	}
	try {
		const { authority } = await authorizeGrantRevoke(
			{
				env,
				callerContext: {
					user: user.mcpUser,
					request: user.request,
				},
			},
			grant.resourceType,
			grant.resourceId,
		)
		await softDeleteGrant({
			db: env.APP_DB,
			orgId,
			grantId: grant.id,
			authority,
			audit: orgAuditWriterFromRequest(env, user.request),
		})
	} catch (error) {
		if (error instanceof AuthorizationError) {
			return { ok: false, error: error.message, status: 403 }
		}
		const message =
			error instanceof Error ? error.message : 'Unable to revoke that grant.'
		return { ok: false, error: message, status: 400 }
	}
	return { ok: true }
}

/**
 * Revoke several grants at once. Each grant gets the same check as a single
 * revoke; one failure does not undo the others, and each reports its result.
 */
export async function revokeOrganizationGrants({
	request,
	env,
	user,
	orgSlug,
	grantIds,
}: {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	grantIds: ReadonlyArray<string>
	orgSlug?: string
}) {
	const access = await resolveOrgManagementAccess({
		request,
		orgSlug,
		env,
		user,
		permission: 'member:write',
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	const results: Array<OrgGrantRevokeResult> = []
	for (const grantId of new Set(grantIds.map((id) => id.trim()))) {
		if (!grantId) continue
		const revoked = await revokeOneGrant({
			env,
			user,
			orgId: access.org.id,
			grantId,
		})
		results.push(
			revoked.ok
				? { grantId, ok: true }
				: { grantId, ok: false, error: revoked.error },
		)
	}
	return operationResult({ ok: true as const, results })
}

function subjectKey(subject: GrantSubject) {
	return `${subject.type}:${subject.id}`
}

function memberLabel(member: {
	username: string | null
	displayName: string | null
}) {
	if (member.username) return `@${member.username}`
	return member.displayName?.trim() || 'Unnamed member'
}

/**
 * Members other than Owners and Admins, and teams, with their direct org-wide
 * read, create, and manage grants.
 */
export async function loadOrgWideAccessSubjects(
	env: Env,
	user: AuthenticatedAppUser,
	orgId: string,
) {
	const actor = { env, request: user.request }
	const [subjects, conferable] = await Promise.all([
		listOrgGrantsForView(env.APP_DB, orgId).then((grants) =>
			listOrgWideReadSubjects(env.APP_DB, orgId, grants),
		),
		computeEffectivePermissions(actor).then((current) =>
			listConferableOrgPermissions(actor, orgId, current),
		),
	])
	return { subjects, conferable }
}

async function listOrgWideReadSubjects(
	db: D1Database,
	orgId: string,
	grants: ReadonlyArray<ListedOrgGrant>,
): Promise<Array<OrgWideReadSubjectView>> {
	const readsBySubject = new Map<string, Array<string>>()
	const createsBySubject = new Map<string, Array<string>>()
	const managesBySubject = new Map<string, Array<string>>()
	for (const grant of grants) {
		if (grant.resourceType !== 'org' || grant.resourceId !== orgId) continue
		const key = subjectKey({ type: grant.subjectType, id: grant.subjectId })
		readsBySubject.set(key, [
			...(readsBySubject.get(key) ?? []),
			...grant.permissions.filter(isOrgWideReadPermission),
		])
		createsBySubject.set(key, [
			...(createsBySubject.get(key) ?? []),
			...grant.permissions.filter(isOrgCreatePermission),
		])
		managesBySubject.set(key, [
			...(managesBySubject.get(key) ?? []),
			...grant.permissions.filter(isOrgWideManagePermission),
		])
	}
	const [members, teams] = await Promise.all([
		listOrgMembers(db, orgId),
		listTeams(db, orgId),
	])
	const subjects: Array<OrgWideReadSubjectView> = []
	for (const member of members) {
		if (member.role === 'owner') continue
		const key = subjectKey({ type: 'user', id: member.userId })
		subjects.push({
			key,
			kind: 'user',
			label: memberLabel(member),
			reads: readsBySubject.get(key) ?? [],
			creates: createsBySubject.get(key) ?? [],
			manages: managesBySubject.get(key) ?? [],
		})
	}
	for (const team of teams) {
		const key = subjectKey({ type: 'team', id: team.id })
		subjects.push({
			key,
			kind: 'team',
			label: `${team.name} (@${team.slug})`,
			reads: readsBySubject.get(key) ?? [],
			creates: createsBySubject.get(key) ?? [],
			manages: managesBySubject.get(key) ?? [],
		})
	}
	return subjects
}

async function resolveOrgWideReadSubject(
	db: D1Database,
	orgId: string,
	raw: string,
): Promise<GrantSubject | null> {
	const [type, id = ''] = raw.split(/:(.*)/s, 2)
	if (!id) return null
	if (type === 'user') {
		const row = await db
			.prepare(
				`SELECT role FROM org_memberships
				 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
			)
			.bind(orgId, id)
			.first<{ role: string }>()
		if (!row || row.role === 'owner') return null
		return { type: 'user', id }
	}
	if (type === 'team') {
		const row = await db
			.prepare(
				`SELECT id FROM teams WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
			)
			.bind(id, orgId)
			.first<{ id: string }>()
		return row ? { type: 'team', id } : null
	}
	return null
}

type OrganizationAccessKind = 'read' | 'create' | 'manage'

const organizationAccessKinds = {
	read: {
		allows: isOrgWideReadPermission,
		onlyError: `Only read access can be granted here: ${orgWideReadPermissions.join(', ')}.`,
		personalError:
			'A personal organization has no members to grant org-wide read access to.',
		emptyError: 'Pick at least one kind of read access.',
	},
	create: {
		allows: isOrgCreatePermission,
		onlyError: `Only create access can be granted here: ${orgCreateAccessOptions.map((option) => option.permission).join(', ')}.`,
		personalError:
			'A personal organization has no members to grant create access to.',
		emptyError: 'Pick at least one kind of create access.',
	},
	manage: {
		allows: isOrgWideManagePermission,
		onlyError: `Only manage access can be granted here: ${orgWideManagePermissions.join(', ')}.`,
		personalError:
			'A personal organization has no members to grant org-wide manage access to.',
		emptyError: 'Pick at least one kind of manage access.',
	},
} satisfies Record<
	OrganizationAccessKind,
	{
		allows: (permission: unknown) => boolean
		onlyError: string
		personalError: string
		emptyError: string
	}
>

/**
 * Set which read-only resource permissions a member or team holds on the
 * organization. Other permissions on that subject's organization grant are
 * kept as they are; nothing here can add a write.
 */
export async function grantOrganizationReadAccess(
	input: OrganizationAccessInput,
) {
	return setOrganizationAccess(input, 'read')
}

/**
 * Set which create permissions (`package:create`, `secret:create`,
 * `integration:create`) a member or team holds on the organization, on top of
 * what the org's member settings give every Member. Other permissions on that
 * subject's organization grant are kept as they are.
 */
export async function grantOrganizationCreateAccess(
	input: OrganizationAccessInput,
) {
	return setOrganizationAccess(input, 'create')
}

/**
 * Set which org-wide package and app manage permissions a member or team
 * holds. Only an Owner may add them. Each saved kind also gets its read
 * permission, which stays when manage is removed. Other permissions on that
 * subject's organization grant are kept as they are.
 */
export async function grantOrganizationManageAccess(
	input: OrganizationAccessInput,
) {
	return setOrganizationAccess(input, 'manage')
}

type OrganizationAccessInput = {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	subject?: unknown
	permissions?: unknown
	orgSlug?: string
}

async function setOrganizationAccess(
	{ request, env, user, orgSlug, ...fields }: OrganizationAccessInput,
	kind: OrganizationAccessKind,
) {
	const config = organizationAccessKinds[kind]
	const access = await resolveOrgManagementAccess({
		request,
		orgSlug,
		env,
		user,
		permission: 'member:write',
	})
	if (!access.ok) {
		return operationResult({ ok: false, error: access.error }, access.status)
	}
	if (access.org.personal) {
		return operationResult(
			{
				ok: false,
				error: config.personalError,
			},
			400,
		)
	}
	const requested = Array.isArray(fields.permissions) ? fields.permissions : []
	const chosen: Array<OrgPermission> = []
	for (const permission of requested) {
		if (!isOrgPermission(permission) || !config.allows(permission)) {
			return operationResult({ ok: false, error: config.onlyError }, 400)
		}
		if (!chosen.includes(permission)) chosen.push(permission)
	}
	const subject = await resolveOrgWideReadSubject(
		env.APP_DB,
		access.org.id,
		typeof fields.subject === 'string' ? fields.subject.trim() : '',
	)
	if (!subject) {
		return operationResult(
			{ ok: false, error: 'Choose a member or team in this organization.' },
			400,
		)
	}
	const ctx = {
		env,
		callerContext: { user: user.mcpUser, request: user.request },
	}
	const existing = (
		await listGrants({
			db: env.APP_DB,
			orgId: access.org.id,
			resourceType: 'org',
			resourceId: access.org.id,
			subjectType: subject.type,
			subjectId: subject.id,
		})
	).filter((grant) => !grant.backfillSource)
	const keptFrom = (grants: typeof existing) =>
		grants
			.flatMap((grant) => grant.permissions)
			.filter(
				(permission): permission is OrgPermission =>
					isOrgPermission(permission) && !config.allows(permission),
			)
	const kept = keptFrom(existing)
	const permissions = [
		...new Set([
			...kept,
			...chosen,
			...(kind === 'manage' ? orgWideReadsFor(chosen) : []),
		]),
	]
	if (permissions.length === 0 && existing.length === 0) {
		return operationResult({ ok: false, error: config.emptyError }, 400)
	}
	try {
		const authorityOf = async () =>
			(await authorizeGrantTarget(ctx, 'org', access.org.id)).authority
		if (permissions.length === 0) {
			// Unchecking the last box clears a grant that held only these.
			for (const grant of existing) {
				await softDeleteGrant({
					db: env.APP_DB,
					orgId: access.org.id,
					grantId: grant.id,
					authority: await authorityOf(),
					audit: orgAuditWriterFromRequest(env, user.request),
				})
			}
			return operationResult({ ok: true as const, permissions: chosen })
		}
		await upsertGrant({
			db: env.APP_DB,
			preserveUnchangedPermissions: true,
			orgId: access.org.id,
			resourceType: 'org',
			resourceId: access.org.id,
			family: 'org',
			subject,
			preset: null,
			permissions,
			authority: await authorityOf(),
			createdByUserId: user.mcpUser.userId,
			audit: orgAuditWriterFromRequest(env, user.request),
		})
	} catch (error) {
		if (error instanceof AuthorizationError) {
			return operationResult({ ok: false, error: error.message }, 403)
		}
		if (error instanceof McpCallerError) {
			return operationResult({ ok: false, error: error.message }, 400)
		}
		throw error
	}
	return operationResult({ ok: true as const, permissions: chosen })
}

/** The read permission each org-wide manage permission's kind needs. */
function orgWideReadsFor(permissions: ReadonlyArray<OrgPermission>) {
	return [
		...new Set(
			permissions.map((permission): OrgPermission =>
				permission.startsWith('app:') ? 'app:read' : 'package:read',
			),
		),
	]
}
