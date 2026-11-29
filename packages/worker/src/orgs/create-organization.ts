import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { getUniqueConstraintField } from '#worker/database-errors.ts'
import { normalizeUsername } from '#worker/identity/username.ts'
import {
	createOrg,
	OrgSlugValidationError,
} from '#worker/orgs/access-writes.ts'
import { FreeOrgLimitError } from '#worker/orgs/billing.ts'
import type { OrgProfileVisibility } from '#worker/orgs/org-public-profile.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import {
	orgHandleRestorableError,
	orgHandleTakenError,
} from '#worker/orgs/org-handle-claim.ts'
import { loadRestorableOrganizationBySlugForPerson } from '#worker/orgs/soft-delete.ts'

export type CreateOrganizationInput = {
	audit: OrgAuditWriter
	personId: string
	slug: string
	displayName: string
	profileVisibility?: OrgProfileVisibility
}

export type CreateOrganizationResult =
	| { ok: true; slug: string }
	| { ok: false; error: string; restorableSlug?: string }

/**
 * Map createOrg slug errors for the web form. Reserved and taken messages are
 * already the same copy username signup / MCP use — pass them through. Format
 * failures get handle-oriented wording (the field label is Handle).
 */
function slugValidationMessage(message: string) {
	if (message.toLowerCase().includes('reserved')) return message
	if (message.toLowerCase().includes('taken')) return orgHandleTakenError
	return 'Use 3 to 32 letters, numbers, and single hyphens. Start and end with a letter or number.'
}

const restorableCreateConflict = Effect.fn(
	'orgs/create-organization.restorableCreateConflict',
)(function* (
	db: D1Database,
	personId: string,
	slug: string,
): Effect.fn.Return<CreateOrganizationResult | null, unknown> {
	const restorable = yield* loadRestorableOrganizationBySlugForPerson({
		db,
		actorUserId: personId,
		slug,
	})
	if (!restorable) return null
	return {
		ok: false,
		error: orgHandleRestorableError(restorable.slug),
		restorableSlug: restorable.slug,
	}
})

/**
 * Web-facing create organization. Validates the display name, then calls the
 * same {@link createOrg} path MCP `orgCreate` uses (slug format, reserved
 * names, shared-namespace collision, the free-org ownership cap). When the
 * handle matches a soft-deleted org this person can restore, returns a
 * restore offer instead of a plain "taken" error.
 */
export const createOrganization = Effect.fn(
	'orgs/create-organization.createOrganization',
)(function* (
	db: D1Database,
	env: Pick<Env, 'BUNDLE_ARTIFACTS_KV'>,
	input: CreateOrganizationInput,
): Effect.fn.Return<CreateOrganizationResult, unknown> {
	const slug = normalizeUsername(input.slug)
	const displayName = input.displayName.trim()
	if (!displayName || displayName.length > 80) {
		return { ok: false as const, error: 'Enter a name up to 80 characters.' }
	}

	const earlyRestorable = yield* restorableCreateConflict(
		db,
		input.personId,
		slug,
	)
	if (earlyRestorable) return earlyRestorable

	return yield* Effect.gen(function* () {
		const created = yield* createOrg({
			db,
			env,
			slug,
			displayName,
			profileVisibility: input.profileVisibility,
			createdByUserId: input.personId,
			audit: input.audit,
		})
		return { ok: true as const, slug: created.slug }
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				if (error instanceof OrgSlugValidationError) {
					const message = slugValidationMessage(error.message)
					if (message === orgHandleTakenError) {
						const restorable = yield* restorableCreateConflict(
							db,
							input.personId,
							slug,
						)
						if (restorable) return restorable
					}
					return { ok: false as const, error: message }
				}
				if (error instanceof FreeOrgLimitError) {
					return { ok: false as const, error: error.message }
				}
				const field = getUniqueConstraintField(error)
				if (field) {
					const restorable = yield* restorableCreateConflict(
						db,
						input.personId,
						slug,
					)
					if (restorable) return restorable
					return { ok: false as const, error: orgHandleTakenError }
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})
