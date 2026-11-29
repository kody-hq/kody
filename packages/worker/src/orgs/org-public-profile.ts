import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { getUserSocialRowByUsername } from '#worker/community/profile-repo.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
import { isPersonalOrg } from './is-personal-org.ts'

export const orgProfileVisibilities = ['public', 'private'] as const

export type OrgProfileVisibility = (typeof orgProfileVisibilities)[number]

export type TeamOrgProfileRow = {
	id: string
	slug: string
	display_name: string | null
	bio: string | null
	avatar_key: string | null
	profile_visibility: OrgProfileVisibility
	created_at: string
}

/** Anything but an explicit `private` is public (same rule as the org avatar route). */
export function orgProfileIsPublic(visibility: string | null | undefined) {
	return visibility !== 'private'
}

/** Stored visibility of a live org row; a missing row reads as public. */
export const loadOrgProfileVisibility = Effect.fn(
	'orgs/org-public-profile.loadOrgProfileVisibility',
)(function* (
	db: D1Database,
	orgId: string,
): Effect.fn.Return<OrgProfileVisibility, unknown> {
	const row = yield* d1(
		'orgs/org-public-profile.loadOrgProfileVisibility.first',
		() =>
			db
				.prepare(
					`SELECT profile_visibility FROM orgs WHERE id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(orgId)
				.first<{ profile_visibility: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	return orgProfileIsPublic(row?.profile_visibility) ? 'public' : 'private'
})

/**
 * A live, unsuspended team org by handle. Signup (personal) orgs return null:
 * their public face is the person's profile and `users.profile_visibility`.
 */
export const loadTeamOrgProfileBySlug = Effect.fn(
	'orgs/org-public-profile.loadTeamOrgProfileBySlug',
)(function* (
	db: D1Database,
	slug: string,
): Effect.fn.Return<TeamOrgProfileRow | null, unknown> {
	const normalized = slug.trim().toLowerCase()
	if (!normalized) return null
	const row = yield* d1(
		'orgs/org-public-profile.loadTeamOrgProfileBySlug.first',
		() =>
			db
				.prepare(
					`SELECT o.id, o.slug, o.display_name, o.bio, o.avatar_key,
				o.profile_visibility, o.created_at
			 FROM orgs o
			 WHERE o.slug = ?${andActiveOrgSql('o')}`,
				)
				.bind(normalized)
				.first<{
					id: string
					slug: string
					display_name: string | null
					bio: string | null
					avatar_key: string | null
					profile_visibility: string | null
					created_at: string
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return null
	if (yield* isPersonalOrg(db, row.id)) return null
	return {
		...row,
		profile_visibility: orgProfileIsPublic(row.profile_visibility)
			? 'public'
			: 'private',
	}
})

/**
 * Whether `/@handle` is a public page, for owner links on package pages. A
 * person follows `users.profile_visibility`; a team org (no `users` row)
 * follows `orgs.profile_visibility`.
 */
export const loadOwnerProfilePublic = Effect.fn(
	'orgs/org-public-profile.loadOwnerProfilePublic',
)(function* (
	db: D1Database,
	handle: string,
): Effect.fn.Return<boolean, unknown> {
	const person = yield* legacy(
		'orgs/org-public-profile.loadOwnerProfilePublic.getUserSocialRowByUsername',
		() => getUserSocialRowByUsername(db, handle),
	)
	if (person) return person.profile_visibility === 'public'
	const org = yield* loadTeamOrgProfileBySlug(db, handle)
	return org?.profile_visibility === 'public'
})
