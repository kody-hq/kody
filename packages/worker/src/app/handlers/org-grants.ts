import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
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
	resolveAuthorizedGrantPermissions,
} from '#mcp/capabilities/access/shared.ts'
import type {
	OrgGrantPersonView,
	OrgGrantRevokeResult,
	OrgGrantSubjectView,
	OrgGrantsLoaderData,
	OrgGrantTeamView,
	OrgWideReadSubjectView,
} from '#universal/loader-data.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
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
export const grantRevokeAllowed = Effect.fn('org-grants.grantRevokeAllowed')(
	function* (
		env: Env,
		user: AuthenticatedAppUser,
		grant: { resourceType: string; resourceId: string },
	) {
		const { resourceType } = grant
		if (!isGrantResourceType(resourceType)) return false
		return yield* Effect.gen(function* () {
			yield* legacy('org-grants.grantRevokeAllowed.authorizeGrantRevoke', () =>
				authorizeGrantRevoke(
					{
						env,
						callerContext: {
							user: user.mcpUser,
							request: user.request,
						},
					},
					resourceType,
					grant.resourceId,
				),
			)
			return true
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					// AuthorizationError is an McpCallerError. Both are denials.
					if (error instanceof McpCallerError) return false
					return yield* Effect.fail(error)
				}),
			),
		)
	},
)

export const loadOrgGrantsData = Effect.fn('org-grants.loadOrgGrantsData')(
	function* (input: {
		env: Env
		user: AuthenticatedAppUser
		org: ManagedOrg
	}): Effect.fn.Return<OrgGrantsLoaderData, unknown> {
		const canManage = yield* legacy(
			'org-grants.loadOrgGrantsData.orgHasPermission',
			() => orgHasPermission(input.env, input.user, 'member:write'),
		)
		const grants = yield* legacy(
			'org-grants.loadOrgGrantsData.listOrgGrantsForView',
			() => listOrgGrantsForView(input.env.APP_DB, input.org.id),
		)
		return {
			ok: true as const,
			org: input.org,
			canManage,
			orgWideRead:
				canManage && !input.org.personal
					? {
							subjects: yield* listOrgWideReadSubjects(
								input.env.APP_DB,
								input.org.id,
								grants,
							),
						}
					: null,
			grants: yield* Effect.forEach(
				grants,
				Effect.fnUntraced(function* (grant) {
					return {
						...grant,
						canRevoke: yield* grantRevokeAllowed(input.env, input.user, grant),
					}
				}),
				{ concurrency: 'unbounded' },
			),
			people:
				canManage && !input.org.personal
					? yield* listGrantPeople(input.env.APP_DB, input.org.id)
					: [],
			subjects: yield* listGrantSubjects(input.env.APP_DB, {
				orgId: input.org.id,
				grants,
				includeEveryone: canManage && !input.org.personal,
			}),
			teams: yield* listGrantTeams(input.env.APP_DB, {
				orgId: input.org.id,
				grants,
				includeEveryone: canManage && !input.org.personal,
			}),
			memberCount: yield* countOrgMembers(input.env.APP_DB, input.org.id),
		}
	},
)

/** Members of an organization, every role. */
export const countOrgMembers = Effect.fn('org-grants.countOrgMembers')(
	function* (db: D1Database, orgId: string) {
		const row = yield* d1('org-grants.countOrgMembers.first', () =>
			db
				.prepare(
					`SELECT COUNT(*) AS count FROM org_memberships
			 WHERE org_id = ? AND deleted_at IS NULL`,
				)
				.bind(orgId)
				.first<{ count: number }>(),
		).pipe(Effect.mapError(outboundCause))
		return row?.count ?? 0
	},
)

/**
 * Teams for the grouped Grants list. A manager sees every team so they can
 * open its access page; anyone else sees only teams that hold a grant here.
 */
const listGrantTeams = Effect.fn('org-grants.listGrantTeams')(function* (
	db: D1Database,
	input: {
		orgId: string
		grants: ReadonlyArray<ListedOrgGrant>
		includeEveryone: boolean
	},
): Effect.fn.Return<Array<OrgGrantTeamView>, unknown> {
	const granted = new Set(
		input.grants
			.filter((grant) => grant.subjectType === 'team')
			.map((grant) => grant.subjectId),
	)
	if (!input.includeEveryone && granted.size === 0) return []
	const teams = yield* legacy('org-grants.listGrantTeams.listTeams', () =>
		listTeams(db, input.orgId),
	)
	return teams
		.filter((team) => input.includeEveryone || granted.has(team.id))
		.map((team) => ({
			teamId: team.id,
			slug: team.slug,
			name: team.name,
			memberCount: team.memberCount,
		}))
})

/**
 * People for the grouped Grants list. A manager sees every member and outside
 * collaborator; anyone else sees only people who hold a direct grant here.
 */
const listGrantSubjects = Effect.fn('org-grants.listGrantSubjects')(function* (
	db: D1Database,
	input: {
		orgId: string
		grants: ReadonlyArray<ListedOrgGrant>
		includeEveryone: boolean
	},
): Effect.fn.Return<Array<OrgGrantSubjectView>, unknown> {
	const [members, outside] = yield* Effect.all(
		[
			legacy('org-grants.listGrantSubjects.listOrgMembers', () =>
				listOrgMembers(db, input.orgId),
			),
			legacy('org-grants.listGrantSubjects.listOutsideCollaborators', () =>
				listOutsideCollaborators(db, input.orgId),
			),
		],
		{ concurrency: 'unbounded' },
	)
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
})

/** Non-owner members, then outside collaborators, for "Give someone access". */
const listGrantPeople = Effect.fn('org-grants.listGrantPeople')(function* (
	db: D1Database,
	orgId: string,
): Effect.fn.Return<Array<OrgGrantPersonView>, unknown> {
	const [members, outside] = yield* Effect.all(
		[
			legacy('org-grants.listGrantPeople.listOrgMembers', () =>
				listOrgMembers(db, orgId),
			),
			legacy('org-grants.listGrantPeople.listOutsideCollaborators', () =>
				listOutsideCollaborators(db, orgId),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return [
		...members
			.filter((member) => member.role !== 'owner' && member.role !== 'admin')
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
})

export const revokeOrganizationGrant = Effect.fn(
	'org-grants.revokeOrganizationGrant',
)(function* ({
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
	const access = yield* legacy(
		'org-grants.revokeOrganizationGrant.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				orgSlug,
				env,
				user,
				permission: 'member:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}

	const grantId =
		typeof fields.grantId === 'string' ? fields.grantId.trim() : ''
	if (!grantId) {
		return operationResult(
			{ ok: false as const, error: 'A grant id is required.' as const },
			400,
		)
	}
	const revoked = yield* revokeOneGrant({
		env,
		user,
		orgId: access.org.id,
		grantId,
	})
	if (!revoked.ok) {
		return operationResult(
			{ ok: false as const, error: revoked.error },
			revoked.status,
		)
	}
	return operationResult({ ok: true as const })
})

/**
 * Revoke one grant in an organization after the same resource check as
 * `accessRevoke`. The caller has already resolved `member:write`.
 */
const revokeOneGrant = Effect.fn('org-grants.revokeOneGrant')(function* ({
	env,
	user,
	orgId,
	grantId,
}: {
	env: Env
	user: AuthenticatedAppUser
	orgId: string
	grantId: string
}): Effect.fn.Return<
	{ ok: true } | { ok: false; error: string; status: number },
	unknown
> {
	const grant = yield* legacy('org-grants.revokeOneGrant.getGrantById', () =>
		getGrantById({ db: env.APP_DB, orgId, grantId }),
	)
	if (!grant || !isGrantResourceType(grant.resourceType)) {
		return {
			ok: false as const,
			error: 'Grant was not found in this organization.' as const,
			status: 400 as const,
		}
	}
	const { resourceType } = grant
	const outcome2 = yield* Effect.gen(function* () {
		yield* legacy('org-grants.revokeOneGrant.authorizeGrantRevoke', () =>
			authorizeGrantRevoke(
				{
					env,
					callerContext: {
						user: user.mcpUser,
						request: user.request,
					},
				},
				resourceType,
				grant.resourceId,
			),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof AuthorizationError) {
					return {
						value: {
							ok: false as const,
							error: error.message,
							status: 403 as const,
						},
					}
				}
				if (error instanceof McpCallerError) {
					return {
						value: {
							ok: false as const,
							error: error.message,
							status: 400 as const,
						},
					}
				}
				return yield* Effect.fail(error)
			}),
		),
	)
	if (outcome2) return outcome2.value
	const outcome3 = yield* Effect.gen(function* () {
		yield* legacy('org-grants.revokeOneGrant.softDeleteGrant', () =>
			softDeleteGrant({
				db: env.APP_DB,
				orgId,
				grantId: grant.id,
				audit: orgAuditWriterFromRequest(env, user.request),
			}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const message =
					error instanceof Error
						? error.message
						: 'Unable to revoke that grant.'
				return {
					value: { ok: false as const, error: message, status: 400 as const },
				}
			}),
		),
	)
	if (outcome3) return outcome3.value
	return { ok: true as const }
})

/**
 * Revoke several grants at once. Each grant gets the same check as a single
 * revoke; one failure does not undo the others, and each reports its result.
 */
export const revokeOrganizationGrants = Effect.fn(
	'org-grants.revokeOrganizationGrants',
)(function* ({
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
	const access = yield* legacy(
		'org-grants.revokeOrganizationGrants.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				orgSlug,
				env,
				user,
				permission: 'member:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	const results: Array<OrgGrantRevokeResult> = []
	for (const grantId of new Set(grantIds.map((id) => id.trim()))) {
		if (!grantId) continue
		const revoked = yield* revokeOneGrant({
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
})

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
 * Members (Owners already hold every permission) and teams an organization
 * grant can give read-only access to, with the reads each already holds.
 */
const listOrgWideReadSubjects = Effect.fn('org-grants.listOrgWideReadSubjects')(
	function* (
		db: D1Database,
		orgId: string,
		grants: ReadonlyArray<ListedOrgGrant>,
	): Effect.fn.Return<Array<OrgWideReadSubjectView>, unknown> {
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
		const [members, teams] = yield* Effect.all(
			[
				legacy('org-grants.listOrgWideReadSubjects.listOrgMembers', () =>
					listOrgMembers(db, orgId),
				),
				legacy('org-grants.listOrgWideReadSubjects.listTeams', () =>
					listTeams(db, orgId),
				),
			],
			{ concurrency: 'unbounded' },
		)
		const subjects: Array<OrgWideReadSubjectView> = []
		for (const member of members) {
			if (member.role === 'owner' || member.role === 'admin') continue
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
	},
)

const resolveOrgWideReadSubject = Effect.fn(
	'org-grants.resolveOrgWideReadSubject',
)(function* (
	db: D1Database,
	orgId: string,
	raw: string,
): Effect.fn.Return<GrantSubject | null, unknown> {
	const [type, id = ''] = raw.split(/:(.*)/s, 2)
	if (!id) return null
	if (type === 'user') {
		const row = yield* d1('org-grants.resolveOrgWideReadSubject.first', () =>
			db
				.prepare(
					`SELECT role FROM org_memberships
				 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
				)
				.bind(orgId, id)
				.first<{ role: string }>(),
		).pipe(Effect.mapError(outboundCause))
		if (!row || row.role === 'owner' || row.role === 'admin') return null
		return { type: 'user', id }
	}
	if (type === 'team') {
		const row = yield* d1('org-grants.resolveOrgWideReadSubject.first', () =>
			db
				.prepare(
					`SELECT id FROM teams WHERE id = ? AND org_id = ? AND deleted_at IS NULL`,
				)
				.bind(id, orgId)
				.first<{ id: string }>(),
		).pipe(Effect.mapError(outboundCause))
		return row ? { type: 'team', id } : null
	}
	return null
})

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
export const grantOrganizationReadAccess = Effect.fn(
	'org-grants.grantOrganizationReadAccess',
)(function* (input: OrganizationAccessInput) {
	return yield* setOrganizationAccess(input, 'read')
})

/**
 * Set which create permissions (`package:create`, `secret:create`,
 * `integration:create`) a member or team holds on the organization, on top of
 * what the org's member settings give every Member. Other permissions on that
 * subject's organization grant are kept as they are.
 */
export const grantOrganizationCreateAccess = Effect.fn(
	'org-grants.grantOrganizationCreateAccess',
)(function* (input: OrganizationAccessInput) {
	return yield* setOrganizationAccess(input, 'create')
})

/**
 * Set which org-wide package and app manage permissions a member or team
 * holds. Only an Owner may add them. Each saved kind also gets its read
 * permission, which stays when manage is removed. Other permissions on that
 * subject's organization grant are kept as they are.
 */
export const grantOrganizationManageAccess = Effect.fn(
	'org-grants.grantOrganizationManageAccess',
)(function* (input: OrganizationAccessInput) {
	return yield* setOrganizationAccess(input, 'manage')
})

type OrganizationAccessInput = {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	subject?: unknown
	permissions?: unknown
	orgSlug?: string
}

const setOrganizationAccess = Effect.fn('org-grants.setOrganizationAccess')(
	function* (
		{ request, env, user, orgSlug, ...fields }: OrganizationAccessInput,
		kind: OrganizationAccessKind,
	) {
		const config = organizationAccessKinds[kind]
		const access = yield* legacy(
			'org-grants.setOrganizationAccess.resolveOrgManagementAccess',
			() =>
				resolveOrgManagementAccess({
					request,
					orgSlug,
					env,
					user,
					permission: 'member:write',
				}),
		)
		if (!access.ok) {
			return operationResult(
				{ ok: false as const, error: access.error },
				access.status,
			)
		}
		if (access.org.personal) {
			return operationResult(
				{
					ok: false as const,
					error: config.personalError,
				},
				400,
			)
		}
		const requested = Array.isArray(fields.permissions)
			? fields.permissions
			: []
		const chosen: Array<OrgPermission> = []
		for (const permission of requested) {
			if (!isOrgPermission(permission) || !config.allows(permission)) {
				return operationResult(
					{ ok: false as const, error: config.onlyError },
					400,
				)
			}
			if (!chosen.includes(permission)) chosen.push(permission)
		}
		const subject = yield* resolveOrgWideReadSubject(
			env.APP_DB,
			access.org.id,
			typeof fields.subject === 'string' ? fields.subject.trim() : '',
		)
		if (!subject) {
			return operationResult(
				{
					ok: false as const,
					error: 'Choose a member or team in this organization.' as const,
				},
				400,
			)
		}
		const ctx = {
			env,
			callerContext: { user: user.mcpUser, request: user.request },
		}
		const existing = yield* legacy(
			'org-grants.setOrganizationAccess.listGrants',
			() =>
				listGrants({
					db: env.APP_DB,
					orgId: access.org.id,
					resourceType: 'org',
					resourceId: access.org.id,
					subjectType: subject.type,
					subjectId: subject.id,
				}),
		)
		const keptFrom = (grants: typeof existing) =>
			grants
				.flatMap((grant) => grant.permissions)
				.filter(
					(permission): permission is OrgPermission =>
						isOrgPermission(permission) && !config.allows(permission),
				)
		const kept = keptFrom(existing)
		// Saving clears a past expiry, so only a live grant's permissions skip the Owner check.
		const now = new Date(yield* Clock.currentTimeMillis).toISOString()
		const liveKept = keptFrom(
			existing.filter((grant) => !grant.expiresAt || grant.expiresAt > now),
		)
		const permissions = [
			...new Set([
				...kept,
				...chosen,
				...(kind === 'manage' ? orgWideReadsFor(chosen) : []),
			]),
		]
		if (permissions.length === 0 && existing.length === 0) {
			return operationResult(
				{ ok: false as const, error: config.emptyError },
				400,
			)
		}
		const outcome4 = yield* Effect.gen(function* () {
			yield* legacy(
				'org-grants.setOrganizationAccess.authorizeGrantTarget',
				() => authorizeGrantTarget(ctx, 'org', access.org.id),
			)
			if (permissions.length === 0) {
				// Unchecking the last box clears a grant that held only these.
				for (const grant of existing) {
					yield* legacy(
						'org-grants.setOrganizationAccess.softDeleteGrant',
						() =>
							softDeleteGrant({
								db: env.APP_DB,
								orgId: access.org.id,
								grantId: grant.id,
								audit: orgAuditWriterFromRequest(env, user.request),
							}),
					)
				}
				return {
					value: operationResult({ ok: true as const, permissions: chosen }),
				}
			}
			const resolved = yield* legacy(
				'org-grants.setOrganizationAccess.resolveAuthorizedGrantPermissions',
				() =>
					resolveAuthorizedGrantPermissions(ctx, {
						family: 'org',
						permissions,
						alreadyHeld: liveKept,
					}),
			)
			yield* legacy('org-grants.setOrganizationAccess.upsertGrant', () =>
				upsertGrant({
					db: env.APP_DB,
					orgId: access.org.id,
					resourceType: 'org',
					resourceId: access.org.id,
					family: 'org',
					subject,
					preset: null,
					permissions: resolved,
					createdByUserId: user.mcpUser.userId,
					audit: orgAuditWriterFromRequest(env, user.request),
				}),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (error instanceof AuthorizationError) {
						return {
							value: operationResult(
								{ ok: false as const, error: error.message },
								403,
							),
						}
					}
					if (error instanceof McpCallerError) {
						return {
							value: operationResult(
								{ ok: false as const, error: error.message },
								400,
							),
						}
					}
					return yield* Effect.fail(error)
				}),
			),
		)
		if (outcome4) return outcome4.value
		return operationResult({ ok: true as const, permissions: chosen })
	},
)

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
