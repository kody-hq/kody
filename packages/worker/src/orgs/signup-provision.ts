import * as Effect from 'effect/Effect'
import {
	deletePersonalOrgForRollback,
	mintPersonalOrgIdForSignup,
	provisionPersonalOrg,
	type ProvisionPersonalOrgInput,
} from './provision.ts'

/**
 * Provision the personal org for a new signup. Requires `orgId` (mint with
 * {@link mintPersonalOrgIdForSignup}) so `orgs.id` is distinct from the person
 * id. Returns the org id used.
 */
export const provisionPersonalOrgForSignup = Effect.fn(
	'orgs/signup-provision.provisionPersonalOrgForSignup',
)(function* (db: D1Database, input: ProvisionPersonalOrgInput) {
	const orgId = input.orgId?.trim() || mintPersonalOrgIdForSignup()
	yield* provisionPersonalOrg(db, { ...input, orgId })
	return orgId
})

export const rollbackPersonalOrgAfterFailedSignup = Effect.fn(
	'orgs/signup-provision.rollbackPersonalOrgAfterFailedSignup',
)(function* (db: D1Database, stableUserId: string, orgId?: string) {
	yield* deletePersonalOrgForRollback(db, stableUserId, orgId)
})

export { mintPersonalOrgIdForSignup }
