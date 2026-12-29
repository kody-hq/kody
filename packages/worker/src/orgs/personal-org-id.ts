import { retryAuthorizationRead } from '#worker/authorization/d1-read-retry.ts'
import {
	brandPersonKeyedOwner,
	mintPersonId,
	ownerIdFromStored,
	type OwnerId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

const blankPersonalOrgFallbackSymbol = Symbol.for(
	'kody.blankPersonalOrgIdFallback',
)

function allowBlankPersonalOrgFallback(): boolean {
	return (
		(globalThis as Record<symbol, unknown>)[blankPersonalOrgFallbackSymbol] ===
		true
	)
}

/**
 * Personal org id recorded on a `users` row.
 *
 * Production live rows are asserted non-blank by migration 0146; blank values
 * throw instead of silently falling back to the legacy equal-id shape (which
 * would point a post-#3053 signup at the wrong org).
 *
 * Permanent: legacy equal-id orgs stay keyed at their stable user id
 * indefinitely (ADR 0063); this helper reads `users.personal_org_id` for both
 * legacy and post-#3053 rows.
 */
export function personalOrgIdFromUserRow(row: {
	personal_org_id?: string | null
	stable_user_id: string
}): OwnerId {
	const stored = row.personal_org_id?.trim() ?? ''
	if (stored !== '') return ownerIdFromStored(stored)
	if (allowBlankPersonalOrgFallback()) {
		return brandPersonKeyedOwner(row.stable_user_id.trim() as PersonId)
	}
	throw new Error(
		`Missing users.personal_org_id for person ${row.stable_user_id.trim() || '<empty>'}. Stamp personal_org_id on the users row instead of relying on an equal-id fallback.`,
	)
}

/**
 * Personal org for an authenticated person, from the stamped `personalOrgId`
 * loaded off `users.personal_org_id`. Throws when the stamp is blank instead
 * of silently branding the person id (which is the wrong org for post-#3053
 * signups).
 */
export function personalOrgIdForPerson(user: {
	userId: PersonId
	personalOrgId?: OwnerId | null
}): OwnerId {
	const stamped = user.personalOrgId
	if (typeof stamped === 'string' && stamped.trim() !== '') {
		return ownerIdFromStored(stamped as string)
	}
	if (allowBlankPersonalOrgFallback()) {
		return brandPersonKeyedOwner(user.userId)
	}
	throw new Error(
		`Missing stamped personalOrgId for person ${user.userId}. Stamp personalOrgId from users.personal_org_id instead of relying on an equal-id fallback.`,
	)
}

/**
 * Concurrent identical personal-org lookups against the same `APP_DB` share
 * one users-row read (KODY-AZ). Cleared when the promise settles so a later
 * ownership conversion (or any write) in this or another isolate still
 * re-reads — module state cannot invalidate other isolates.
 *
 * When a `request` is passed, the settled id is also kept for that request
 * (KODY-BF): sequential `credential(key)` opens on a queue consumer re-use
 * one users SELECT without caching across requests or other users.
 */
const inflightPersonalOrgIds = createPromiseLruCacheByBinding<OwnerId>({
	retainSettled: false,
})

const personalOrgIdByRequest = new WeakMap<
	RequestContext,
	Map<string, Promise<OwnerId>>
>()

/**
 * Resolve personal org id when only a person id and DB are available (no
 * stamped `personalOrgId` on the caller). Prefer this over branding the
 * person id for org-keyed storage lookups.
 *
 * Pass `request` on credential open / package execute paths so sequential
 * need-key resolution within one execution shares one users read.
 */
export async function loadPersonalOrgIdForPerson(
	db: D1Database,
	personId: PersonId,
	request?: RequestContext | null,
): Promise<OwnerId> {
	if (request) {
		let byPerson = personalOrgIdByRequest.get(request)
		if (!byPerson) {
			byPerson = new Map()
			personalOrgIdByRequest.set(request, byPerson)
		}
		const cached = byPerson.get(personId)
		if (cached) return cached
		const pending = loadPersonalOrgIdForPersonInflight(db, personId).catch(
			(error: unknown) => {
				if (byPerson.get(personId) === pending) byPerson.delete(personId)
				throw error
			},
		)
		byPerson.set(personId, pending)
		return pending
	}
	return loadPersonalOrgIdForPersonInflight(db, personId)
}

async function loadPersonalOrgIdForPersonInflight(
	db: D1Database,
	personId: PersonId,
): Promise<OwnerId> {
	return inflightPersonalOrgIds.for(db).getOrCreate({
		cacheKey: personId,
		create: () =>
			retryAuthorizationRead(() => readPersonalOrgIdForPerson(db, personId)),
	})
}

/**
 * Drop an in-flight personal-org id after `users.personal_org_id` changes
 * (ownership conversion). Safe no-op when nothing is in flight; call after
 * the write batch commits. Request-scoped entries die with the request.
 */
export function forgetPersonalOrgIdForPerson(
	db: D1Database,
	personId: PersonId,
) {
	inflightPersonalOrgIds.for(db).delete(personId)
}

async function readPersonalOrgIdForPerson(
	db: D1Database,
	personId: PersonId,
): Promise<OwnerId> {
	const row = await db
		.prepare(
			`SELECT personal_org_id, stable_user_id FROM users
			 WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(personId)
		.first<{ personal_org_id: string | null; stable_user_id: string }>()
	if (!row) {
		// Equal-id fixtures that provision an org without a users row still key
		// storage at the person id. Production always has a live users row.
		return brandPersonKeyedOwner(personId)
	}
	return personalOrgIdFromUserRow(row)
}

/** Mint a fresh owner id for a new personal (or team) org row. */
export function mintOwnerId(): OwnerId {
	return ownerIdFromStored(mintPersonId() as string)
}
