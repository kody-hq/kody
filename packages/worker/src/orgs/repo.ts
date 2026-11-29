import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import {
	chunkArray,
	maxD1BoundParameters,
} from '@kody-internal/shared/chunk.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type {
	OrgRole,
	RequestOrg,
} from '@kody-internal/shared/request-context.ts'
import {
	type GrantSubjectChoices,
	grantSubjectMatchSql,
} from '#worker/authorization/grant-subjects.ts'
import { memoizeOrgRequest } from './request-memo.ts'
import { personalOrgIdSql } from '#worker/orgs/personal-org-sql.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'

export type OrgRecord = {
	id: string
	slug: string
	display_name: string | null
	avatar_key: string | null
	plan: string
	entitlement_ladder: string
}

export type OrgBinding = {
	org: RequestOrg
	/** Null for outside collaborators who hold a live grant but no membership. */
	role: OrgRole | null
}

/**
 * Thrown when a person has no live personal-org membership row. Session auth
 * catches this and treats the request as unauthenticated (defense in depth for
 * soft-deleted people whose cookie still resolved before the live users filter).
 */
export class PersonalOrgBindingMissingError extends Error {
	constructor(personId: string) {
		super(
			`No live personal-org membership for person ${personIdFromStored(personId)}. Every person must have users.personal_org_id (or legacy org_id = user_id) with a live membership.`,
		)
		this.name = 'PersonalOrgBindingMissingError'
	}
}

export type PersonOrg = OrgRecord & {
	role: OrgRole | null
}

const orgSelect = `id, slug, display_name, avatar_key, plan, entitlement_ladder`

export const getOrgById = Effect.fn('orgs/repo.getOrgById')(function* (
	db: D1Database,
	orgId: string,
) {
	return yield* memoizeOrgRequest({
		readOnly: true,
		key: `org:id:${orgId}`,
		load: () =>
			d1('orgs/repo.getOrgById.first', () =>
				db
					.prepare(
						`SELECT ${orgSelect}
					 FROM orgs WHERE id = ?${andLiveDeletedAtSql()}`,
					)
					.bind(orgId)
					.first<OrgRecord>(),
			).pipe(Effect.mapError(outboundCause)),
	})
})

export const getOrgBySlug = Effect.fn('orgs/repo.getOrgBySlug')(function* (
	db: D1Database,
	slug: string,
) {
	const normalized = slug.trim().toLowerCase()
	if (!normalized) return null
	return yield* memoizeOrgRequest({
		readOnly: true,
		key: `org:slug:${normalized}`,
		load: () =>
			d1('orgs/repo.getOrgBySlug.first', () =>
				db
					.prepare(
						`SELECT ${orgSelect}
					 FROM orgs WHERE slug = ?${andLiveDeletedAtSql()}`,
					)
					.bind(normalized)
					.first<OrgRecord>(),
			).pipe(Effect.mapError(outboundCause)),
	})
})

export const getLiveOwnerMembership = Effect.fn(
	'orgs/repo.getLiveOwnerMembership',
)(function* (db: D1Database, orgId: string, userId: string) {
	return yield* d1('orgs/repo.getLiveOwnerMembership.first', () =>
		db
			.prepare(
				`SELECT org_id, user_id, role
			 FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND role = 'owner' AND deleted_at IS NULL`,
			)
			.bind(orgId, userId)
			.first<{ org_id: string; user_id: string; role: OrgRole }>(),
	).pipe(Effect.mapError(outboundCause))
})

function toBinding(row: {
	org_id: string
	org_slug: string | null
	role: OrgRole | null
}): OrgBinding {
	return {
		org: {
			id: ownerIdFromStored(row.org_id),
			slug: row.org_slug?.trim() || null,
		},
		role: row.role,
	}
}

/**
 * The person's personal org (id = stable user id). Throws when the owner
 * membership is missing — P4 does not invent a binding.
 */
type OrgAccessRow = {
	org_id: string
	org_slug: string
	role: OrgRole | null
	suspended_at: string | null
	deleted_at: string | null
}

/**
 * Grant-only binding answers "is this non-member a guest through a grant".
 * Every caller ORs it with live membership, and an `org` subject grant only
 * reaches live members, so it can never bind a guest.
 */
export const grantOnlyBindingSubjects = {
	user: 'include',
	team: 'include',
	org: {
		exclude:
			'An org subject grant only reaches live members, and every caller already ORs this with live membership.',
	},
	profile: {
		exclude:
			'Profile grants narrow a profile; they never grant the person behind it.',
	},
} as const satisfies GrantSubjectChoices

/**
 * A `SELECT 1` over grants that `personId` holds, directly or through a live
 * team seat, in the org named by `orgIdSql`. Bind the binds after any
 * placeholders in `orgIdSql`.
 */
export const liveGrantForPersonSql = Effect.fn(
	'orgs/repo.liveGrantForPersonSql',
)(function* (
	orgIdSql: string,
	personId: string,
): Effect.fn.Return<{ sql: string; binds: Array<string> }, unknown> {
	const subjectMatch = yield* grantSubjectMatchSql({
		subjects: grantOnlyBindingSubjects,
		personId,
	})
	return {
		sql: `SELECT 1 FROM grants g
	        WHERE g.org_id = ${orgIdSql}
	          AND g.deleted_at IS NULL
	          AND ${subjectMatch.sql}`,
		binds: subjectMatch.binds,
	}
})

function bindingFromAccessRow(row: OrgAccessRow | null): OrgBinding | null {
	if (!row?.org_slug?.trim()) return null
	if (row.deleted_at || row.suspended_at) return null
	return {
		org: {
			id: ownerIdFromStored(row.org_id),
			slug: row.org_slug.trim(),
		},
		role: row.role,
	}
}

/**
 * Organization named by `slug` when `personId` is a live member or holds a
 * grant there (directly, or through a team). Missing, suspended, and
 * deleted organizations are denied the same way.
 */
export const loadOrgBindingForSlug = Effect.fn(
	'orgs/repo.loadOrgBindingForSlug',
)(function* (
	db: D1Database,
	personId: string,
	slug: string,
): Effect.fn.Return<OrgBinding | null, unknown> {
	const normalized = slug.trim().toLowerCase()
	return yield* memoizeOrgRequest({
		readOnly: true,
		key: `org-binding:slug:${personId}:${normalized}`,
		load: Effect.fn('orgs/repo.load')(function* () {
			return (
				(yield* loadOrgBindingsForSlugs(db, personId, [normalized])).get(
					normalized,
				) ?? null
			)
		}),
	})
})

/**
 * {@link loadOrgBindingForSlug} for many slugs in one round trip per chunk,
 * keyed by normalized slug. Slugs without a binding are absent.
 */
export const loadOrgBindingsForSlugs = Effect.fn(
	'orgs/repo.loadOrgBindingsForSlugs',
)(function* (
	db: D1Database,
	personId: string,
	slugs: ReadonlyArray<string>,
): Effect.fn.Return<Map<string, OrgBinding>, unknown> {
	const normalized = [
		...new Set(slugs.map((slug) => slug.trim().toLowerCase()).filter(Boolean)),
	]
	const bindings = new Map<string, OrgBinding>()
	if (normalized.length === 0) return bindings
	const liveGrant = yield* liveGrantForPersonSql('o.id', personId)
	const chunkSize = maxD1BoundParameters - liveGrant.binds.length - 1
	for (const chunk of chunkArray(normalized, chunkSize)) {
		const result = yield* d1('orgs/repo.loadOrgBindingsForSlugs.all', () =>
			db
				.prepare(
					`SELECT o.id AS org_id,
				        o.slug AS org_slug,
				        o.suspended_at AS suspended_at,
				        o.deleted_at AS deleted_at,
				        m.role AS role,
				        CASE WHEN m.role IS NULL AND EXISTS (${liveGrant.sql})
				          THEN 1 ELSE 0 END AS live_grant
				 FROM orgs o
				 LEFT JOIN org_memberships m
				   ON m.org_id = o.id
				  AND m.user_id = ?
				  AND m.deleted_at IS NULL
				 WHERE o.slug IN (${chunk.map(() => '?').join(', ')})`,
				)
				.bind(...liveGrant.binds, personId, ...chunk)
				.all<OrgAccessRow & { live_grant: number }>(),
		).pipe(Effect.mapError(outboundCause))
		for (const row of result.results ?? []) {
			if (!row.role && row.live_grant !== 1) continue
			const binding = bindingFromAccessRow(row)
			if (binding) bindings.set(row.org_slug, binding)
		}
	}
	return bindings
})

export type ListedOrganization = {
	slug: string
	displayName: string | null
	role: OrgRole | null
	personal: boolean
	avatarKey: string | null
}

export const listOrganizationsForPerson = Effect.fn(
	'orgs/repo.listOrganizationsForPerson',
)(function* (
	db: D1Database,
	personId: string,
): Effect.fn.Return<Array<ListedOrganization>, unknown> {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const membershipStatement = db
		.prepare(
			`SELECT o.slug AS slug,
			        o.display_name AS display_name,
			        o.avatar_key AS avatar_key,
			        m.role AS role,
			        CASE WHEN o.id = COALESCE(
			          (SELECT ${personalOrgIdSql}
			           FROM users u
			           WHERE u.stable_user_id = ?
			             AND u.deleted_at IS NULL
			           LIMIT 1),
			          ?
			        ) THEN 1 ELSE 0 END AS personal
			 FROM org_memberships m
			 INNER JOIN orgs o ON o.id = m.org_id
			 WHERE m.user_id = ?
			   AND m.deleted_at IS NULL${andActiveOrgSql('o')}`,
		)
		.bind(personId, personId, personId)
	const grantStatement = db
		.prepare(
			`SELECT DISTINCT o.slug AS slug, o.display_name AS display_name,
			        o.avatar_key AS avatar_key
			 FROM grants g
			 INNER JOIN orgs o ON o.id = g.org_id
			 WHERE g.deleted_at IS NULL
			   AND (g.expires_at IS NULL OR g.expires_at > ?)
			   AND g.subject_type = 'user'
			   AND g.subject_id = ?${andActiveOrgSql('o')}
			   AND NOT EXISTS (
			     SELECT 1 FROM org_memberships m
			     WHERE m.org_id = o.id
			       AND m.user_id = ?
			       AND m.deleted_at IS NULL
			   )
			 UNION
			 SELECT DISTINCT o.slug AS slug, o.display_name AS display_name,
			        o.avatar_key AS avatar_key
			 FROM team_members tm
			 INNER JOIN teams t
			   ON t.id = tm.team_id
			  AND t.deleted_at IS NULL
			 INNER JOIN grants g
			   ON g.subject_type = 'team'
			  AND g.subject_id = t.id
			  AND g.org_id = t.org_id
			  AND g.deleted_at IS NULL
			  AND (g.expires_at IS NULL OR g.expires_at > ?)
			 INNER JOIN orgs o ON o.id = t.org_id
			 WHERE tm.user_id = ?
			   AND tm.deleted_at IS NULL${andActiveOrgSql('o')}
			   AND NOT EXISTS (
			     SELECT 1 FROM org_memberships m
			     WHERE m.org_id = o.id
			       AND m.user_id = ?
			       AND m.deleted_at IS NULL
			   )`,
		)
		.bind(now, personId, personId, now, personId, personId)
	const [memberships, grants] = (yield* d1(
		'orgs/repo.listOrganizationsForPerson.batch',
		() => db.batch([membershipStatement, grantStatement]),
	).pipe(Effect.mapError(outboundCause))) as [
		D1Result<{
			slug: string
			display_name: string | null
			avatar_key: string | null
			role: OrgRole
			personal: number
		}>,
		D1Result<{
			slug: string
			display_name: string | null
			avatar_key: string | null
		}>,
	]
	const listed = [
		...(memberships.results ?? []).map((row) => ({
			slug: row.slug,
			displayName: row.display_name,
			role: row.role,
			personal: row.personal === 1,
			avatarKey: row.avatar_key,
		})),
		...(grants.results ?? []).map((row) => ({
			slug: row.slug,
			displayName: row.display_name,
			role: null as OrgRole | null,
			personal: false,
			avatarKey: row.avatar_key,
		})),
	]
	listed.sort((left, right) => {
		if (left.personal !== right.personal) return left.personal ? -1 : 1
		return left.slug.localeCompare(right.slug)
	})
	return listed
})

export const countPendingInvitesForPerson = Effect.fn(
	'orgs/repo.countPendingInvitesForPerson',
)(function* (
	db: D1Database,
	input: { email: string; username: string; now: string },
) {
	const row = yield* d1('orgs/repo.countPendingInvitesForPerson.first', () =>
		db
			.prepare(
				`SELECT COUNT(*) AS count
			 FROM invites i
			 INNER JOIN orgs o ON o.id = i.org_id
			 WHERE i.status = 'pending'
			   AND i.expires_at > ?${andActiveOrgSql('o')}
			   AND (
			     lower(COALESCE(i.invitee_email, '')) = lower(?)
			     OR lower(COALESCE(i.invitee_username, '')) = lower(?)
			   )`,
			)
			.bind(input.now, input.email, input.username)
			.first<{ count: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return Number(row?.count ?? 0)
})

export type PendingInviteSummary = {
	id: string
	orgSlug: string
	orgDisplayName: string | null
	orgPersonal: boolean
	kind: string
	role: string | null
	resourceType: string | null
	preset: string | null
	/** Set for a grant invite on a live package in the inviting org. */
	packageName: string | null
	expiresAt: string
}

export const listPendingInvitesForPerson = Effect.fn(
	'orgs/repo.listPendingInvitesForPerson',
)(function* (
	db: D1Database,
	input: {
		email: string
		/** False keeps email-addressed invites out until the address is verified. */
		emailVerified?: boolean
		username: string
		now: string
	},
): Effect.fn.Return<Array<PendingInviteSummary>, unknown> {
	const rows = yield* d1('orgs/repo.listPendingInvitesForPerson.all', () =>
		db
			.prepare(
				`SELECT i.id AS id, o.slug AS org_slug, o.display_name AS org_display_name,
			        i.kind AS kind, i.role AS role, i.resource_type AS resource_type,
			        i.preset AS preset, i.expires_at AS expires_at,
			        sp.name AS package_name,
			        EXISTS (
			          SELECT 1 FROM users owner
			          WHERE COALESCE(NULLIF(TRIM(owner.personal_org_id), ''), owner.stable_user_id) = o.id
			            AND owner.deleted_at IS NULL
			        ) AS org_personal
			 FROM invites i
			 INNER JOIN orgs o ON o.id = i.org_id
			 LEFT JOIN saved_packages sp
			   ON i.kind = 'grant' AND i.resource_type = 'package'
			  AND sp.id = i.resource_id AND sp.user_id = i.org_id
			  AND sp.deleted_at IS NULL
			 WHERE i.status = 'pending'
			   AND i.expires_at > ?${andActiveOrgSql('o')}
			   AND (
			     (? = 1 AND lower(COALESCE(i.invitee_email, '')) = lower(?))
			     OR lower(COALESCE(i.invitee_username, '')) = lower(?)
			   )${andLiveDeletedAtSql('o')}
			 ORDER BY i.created_at DESC`,
			)
			.bind(
				input.now,
				input.emailVerified === false ? 0 : 1,
				input.email,
				input.username,
			)
			.all<{
				id: string
				org_slug: string
				org_display_name: string | null
				kind: string
				role: string | null
				resource_type: string | null
				preset: string | null
				expires_at: string
				package_name: string | null
				org_personal: number | null
			}>(),
	).pipe(Effect.mapError(outboundCause))
	return (rows.results ?? []).map((row) => ({
		id: row.id,
		orgSlug: row.org_slug,
		orgDisplayName: row.org_display_name,
		orgPersonal: row.org_personal === 1,
		kind: row.kind,
		role: row.role,
		resourceType: row.resource_type,
		preset: row.preset,
		packageName: row.package_name,
		expiresAt: row.expires_at,
	}))
})

type OrgBindingRow = { org_id: string; org_slug: string; role: OrgRole }

/**
 * Live personal-org membership for a person via `users.personal_org_id`
 * (fallback: founding `org_id = user_id` when the column is blank).
 */
export function orgBindingForPersonStatement(
	db: D1Database,
	personId: string,
): D1PreparedStatement {
	return db
		.prepare(
			`SELECT o.id AS org_id, o.slug AS org_slug, m.role AS role
			 FROM users u
			 INNER JOIN org_memberships m
			   ON m.user_id = u.stable_user_id
			  AND m.org_id = COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id)
			  AND m.deleted_at IS NULL
			 INNER JOIN orgs o ON o.id = m.org_id
			 WHERE u.stable_user_id = ?
			   AND u.deleted_at IS NULL${andLiveDeletedAtSql('o')}
			 LIMIT 1`,
		)
		.bind(personId)
}

export function orgBindingForPersonFromRow(
	personId: string,
	row: OrgBindingRow | null,
): OrgBinding {
	if (!row) {
		throw new PersonalOrgBindingMissingError(personId)
	}
	return toBinding(row)
}

export const loadOrgBindingForPerson = Effect.fn(
	'orgs/repo.loadOrgBindingForPerson',
)(function* (
	db: D1Database,
	personId: string,
): Effect.fn.Return<OrgBinding, unknown> {
	return yield* memoizeOrgRequest({
		readOnly: true,
		key: `org-binding:personal:${personId}`,
		load: Effect.fn('orgs/repo.load')(function* () {
			return orgBindingForPersonFromRow(
				personId,
				yield* d1('orgs/repo.load.first', () =>
					orgBindingForPersonStatement(db, personId).first<OrgBindingRow>(),
				).pipe(Effect.mapError(outboundCause)),
			)
		}),
	})
})

/**
 * Bind a person to a specific org: live membership, or any live grant in that
 * org held directly or through a team (outside collaborator, role null).
 * Returns null when neither applies, or when the org is soft-deleted or
 * suspended. Same access rule as {@link loadOrgBindingForSlug}.
 */
export const orgBindingForOrgStatements = Effect.fn(
	'orgs/repo.orgBindingForOrgStatements',
)(function* (
	db: D1Database,
	personId: string,
	orgId: string,
): Effect.fn.Return<
	{ membership: D1PreparedStatement; grant: D1PreparedStatement },
	unknown
> {
	const liveGrant = yield* liveGrantForPersonSql('o.id', personId)
	return {
		membership: db
			.prepare(
				`SELECT o.id AS org_id, o.slug AS org_slug, m.role AS role
			 FROM org_memberships m
			 INNER JOIN orgs o ON o.id = m.org_id
			 WHERE m.user_id = ?
			   AND m.org_id = ?
			   AND m.deleted_at IS NULL${andActiveOrgSql('o')}
			 LIMIT 1`,
			)
			.bind(personId, orgId),
		grant: db
			.prepare(
				`SELECT o.id AS org_id, o.slug AS org_slug
			 FROM orgs o
			 WHERE o.id = ?${andActiveOrgSql('o')}
			   AND EXISTS (${liveGrant.sql})
			 LIMIT 1`,
			)
			.bind(orgId, ...liveGrant.binds),
	}
})

export function orgBindingForOrgFromRows(rows: {
	membership: OrgBindingRow | null
	grant: { org_id: string; org_slug: string } | null
}): OrgBinding | null {
	if (rows.membership) return toBinding(rows.membership)
	if (!rows.grant) return null
	return toBinding({ ...rows.grant, role: null })
}

/**
 * Live membership or grant binding for `(personId, orgId)`. Memoized once per
 * HTTP request (same key) so package-page / viewer-access fans that call this
 * from several permission helpers do not re-query D1 for the same pair
 * (KODY-98). Outside a request context every call hits D1.
 */
export const loadOrgBindingForOrg = Effect.fn('orgs/repo.loadOrgBindingForOrg')(
	function* (
		db: D1Database,
		personId: string,
		orgId: string,
	): Effect.fn.Return<OrgBinding | null, unknown> {
		return yield* memoizeOrgRequest({
			key: `org-binding:${personId}:${orgId}`,
			load: () => loadLiveOrgBindingForOrg(db, personId, orgId),
		})
	},
)

/** Uncached binding, for a write that must see current membership. */
export const loadLiveOrgBindingForOrg = Effect.fn(
	'orgs/repo.loadLiveOrgBindingForOrg',
)(function* (
	db: D1Database,
	personId: string,
	orgId: string,
): Effect.fn.Return<OrgBinding | null, unknown> {
	const statements = yield* orgBindingForOrgStatements(db, personId, orgId)
	const membership = yield* d1('orgs/repo.loadLiveOrgBindingForOrg.first', () =>
		statements.membership.first<OrgBindingRow>(),
	).pipe(Effect.mapError(outboundCause))
	if (membership) return toBinding(membership)
	const grant = yield* d1('orgs/repo.loadLiveOrgBindingForOrg.first', () =>
		statements.grant.first<{
			org_id: string
			org_slug: string
		}>(),
	).pipe(Effect.mapError(outboundCause))
	return orgBindingForOrgFromRows({ membership: null, grant })
})

/** True when the org exists and is neither soft-deleted nor suspended. */
export const isOrgActive = Effect.fn('orgs/repo.isOrgActive')(function* (
	db: D1Database,
	orgId: string,
): Effect.fn.Return<boolean, unknown> {
	const row = yield* d1('orgs/repo.isOrgActive.first', () =>
		db
			.prepare(
				`SELECT 1 AS ok FROM orgs o WHERE o.id = ?${andActiveOrgSql('o')}`,
			)
			.bind(orgId)
			.first<{ ok: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return row != null
})

/**
 * Orgs the person can pick: live memberships union orgs where they hold a
 * live grant directly or through a team. Soft-deleted and suspended orgs are
 * excluded. Grant-only rows have `role: null`.
 */
export const listOrgsForPerson = Effect.fn('orgs/repo.listOrgsForPerson')(
	function* (
		db: D1Database,
		personId: string,
	): Effect.fn.Return<Array<PersonOrg>, unknown> {
		const liveGrant = yield* liveGrantForPersonSql('o.id', personId)
		const rows = yield* d1('orgs/repo.listOrgsForPerson.all', () =>
			db
				.prepare(
					`SELECT o.id, o.slug, o.display_name, o.avatar_key, o.plan, o.entitlement_ladder,
			        m.role AS role
			 FROM orgs o
			 LEFT JOIN org_memberships m
			   ON m.org_id = o.id
			  AND m.user_id = ?
			  AND m.deleted_at IS NULL
			 WHERE (
			     m.user_id IS NOT NULL
			     OR EXISTS (${liveGrant.sql})
			   )${andActiveOrgSql('o')}
			 ORDER BY o.slug ASC, o.id ASC`,
				)
				.bind(personId, ...liveGrant.binds)
				.all<OrgRecord & { role: OrgRole | null }>(),
		).pipe(Effect.mapError(outboundCause))
		return (rows.results ?? []).map((row) => ({
			...row,
			role: row.role ?? null,
		}))
	},
)
