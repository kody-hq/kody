import * as Effect from 'effect/Effect'
import { getOrgById } from '#worker/orgs/repo.ts'

/** Slug of the signup organization, whose id is the person's stable user id. */
export const readSignupOrgSlug = Effect.fn(
	'orgs/signup-org-slug.readSignupOrgSlug',
)(function* (db: D1Database, ownerId: string) {
	const org = yield* getOrgById(db, ownerId)
	const slug = org?.slug?.trim() ?? ''
	if (!slug) {
		return yield* Effect.fail(
			new Error(`Signup organization is missing for ${ownerId}.`),
		)
	}
	return slug
})

/**
 * Prefer an already-known slug. Lookup failures stay local so best-effort
 * fan-out can skip the link instead of failing the caller.
 */
export const readSignupOrgSlugOrNull = Effect.fn(
	'orgs/signup-org-slug.readSignupOrgSlugOrNull',
)(function* (db: D1Database, ownerId: string, orgSlug?: string) {
	const provided = orgSlug?.trim()
	if (provided) return provided
	return yield* Effect.gen(function* () {
		return yield* readSignupOrgSlug(db, ownerId)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(function () {
				void cause

				return null
			}),
		),
	)
})
