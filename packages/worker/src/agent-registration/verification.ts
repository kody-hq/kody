import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { AgentClaimRequest } from './claim-types.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { normalizeEmailAddress } from '#worker/email/address.ts'
import { isAccountEmailVerified } from '#worker/identity/email-verification-state.ts'
import { normalizeUserCode } from '#worker/oauth-device/device-grant.ts'
import {
	deviceUserCodeIpRateLimit,
	deviceUserCodeRateLimit,
} from '#worker/oauth-device/verification.ts'
import { isOrgAuthorizeError } from '#worker/orgs/authorize-error.ts'
import {
	resolveAccessibleOrgBySlug,
	selectConsentOrgsForLoader,
} from '#worker/orgs/oauth-authorize.ts'
import { listOrgsForPerson } from '#worker/orgs/repo.ts'
import { checkRateLimit, releaseRateLimit } from '#worker/rate-limit.ts'
import {
	decideAgentRegistration,
	findOpenAgentRegistrationByAttemptTokenHash,
	hashAgentRegistrationSecret,
	type AgentRegistrationRow,
} from './store.ts'

export type AgentClaimUser = {
	/** Stable person id (`users.stable_user_id`). */
	personId: string
	email: string
}

export type { AgentClaimOrg, AgentClaimRequest } from './claim-types.ts'

export type AgentClaimLookupResult =
	| { kind: 'found'; request: AgentClaimRequest }
	| { kind: 'not_found' }
	| { kind: 'email_mismatch'; claimEmail: string }

export type AgentClaimDecisionResult =
	| { kind: 'approved' | 'denied' }
	| { kind: 'not_found' | 'invalid_code' | 'email_unverified' }
	| { kind: 'email_mismatch'; claimEmail: string }
	| { kind: 'org_error'; message: string }
	| { kind: 'rate_limited'; retryAfterSeconds: number }

const findOpenRegistration = Effect.fn('verification.findOpenRegistration')(
	function* (
		env: Env,
		attemptToken: string | null,
	): Effect.fn.Return<AgentRegistrationRow | null, unknown> {
		if (!attemptToken) return null
		return yield* findOpenAgentRegistrationByAttemptTokenHash(
			env.APP_DB,
			yield* hashAgentRegistrationSecret(attemptToken),
		)
	},
)

function emailMatches(row: AgentRegistrationRow, user: AgentClaimUser) {
	return normalizeEmailAddress(user.email) === row.claim_email
}

export const lookupAgentClaim = Effect.fn('verification.lookupAgentClaim')(
	function* (input: {
		env: Env
		user: AgentClaimUser
		attemptToken: string | null
	}): Effect.fn.Return<AgentClaimLookupResult, unknown> {
		const row = yield* findOpenRegistration(input.env, input.attemptToken)
		if (!row) return { kind: 'not_found' }
		if (!emailMatches(row, input.user)) {
			return { kind: 'email_mismatch', claimEmail: row.claim_email }
		}
		const accessible = yield* legacy(
			'verification.lookupAgentClaim.listOrgsForPerson',
			() => listOrgsForPerson(input.env.APP_DB, input.user.personId),
		)
		const consent = selectConsentOrgsForLoader(accessible, null)
		return {
			kind: 'found',
			request: {
				claimEmail: row.claim_email,
				attemptExpiresAt: row.attempt_expires_at,
				orgs: consent.orgs,
				selectedOrgSlug: consent.selectedOrgSlug,
			},
		}
	},
)

/** Checks a typed code under the per-person and per-IP miss limits. */
const checkUserCode = Effect.fn('verification.checkUserCode')(
	function* (input: {
		request: Request
		env: Env
		user: AgentClaimUser
		row: AgentRegistrationRow
		userCode: string | null
	}): Effect.fn.Return<
		| { kind: 'ok' }
		| { kind: 'invalid_code' }
		| { kind: 'rate_limited'; retryAfterSeconds: number },
		unknown
	> {
		const userCode = normalizeUserCode(input.userCode)
		if (!userCode) return { kind: 'invalid_code' }
		const keys = {
			person: `agent-claim:verify:person:${input.user.personId}`,
			ip: `agent-claim:verify:ip:${getRequestIp(input.request) ?? 'unknown'}`,
		}
		const person = yield* legacy(
			'verification.checkUserCode.checkRateLimit',
			() =>
				checkRateLimit(input.env.APP_DB, keys.person, deviceUserCodeRateLimit),
		)
		if (!person.allowed) {
			return {
				kind: 'rate_limited',
				retryAfterSeconds: person.retryAfterSeconds ?? 60,
			}
		}
		const ip = yield* legacy('verification.checkUserCode.checkRateLimit', () =>
			checkRateLimit(input.env.APP_DB, keys.ip, deviceUserCodeIpRateLimit),
		)
		if (!ip.allowed) {
			yield* legacy('verification.checkUserCode.releaseRateLimit', () =>
				releaseRateLimit(input.env.APP_DB, keys.person),
			)
			return {
				kind: 'rate_limited',
				retryAfterSeconds: ip.retryAfterSeconds ?? 60,
			}
		}
		if (
			(yield* hashAgentRegistrationSecret(userCode)) !==
			input.row.user_code_hash
		) {
			yield* Effect.forkDetach(
				legacy('verification.checkUserCode.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(input.env),
						category: 'oauth',
						action: 'agent_claim',
						result: 'failure',
						email: input.user.email,
						ip: getRequestIp(input.request) ?? undefined,
						reason: 'user_code_mismatch',
					}),
				),
				{ startImmediately: true },
			)
			return { kind: 'invalid_code' }
		}
		yield* legacy('verification.checkUserCode.releaseRateLimit', () =>
			releaseRateLimit(input.env.APP_DB, keys.person),
		)
		yield* legacy('verification.checkUserCode.releaseRateLimit', () =>
			releaseRateLimit(input.env.APP_DB, keys.ip),
		)
		return { kind: 'ok' }
	},
)

const resolveClaimOrgId = Effect.fn('verification.resolveClaimOrgId')(
	function* (input: {
		env: Env
		personId: string
		orgSlug: string | null
	}): Effect.fn.Return<{ orgId: string } | { message: string }, unknown> {
		const result1 = yield* Effect.gen(function* () {
			const orgSlug = input.orgSlug
			if (orgSlug) {
				return {
					value: {
						orgId: (yield* legacy(
							'verification.resolveClaimOrgId.resolveAccessibleOrgBySlug',
							() =>
								resolveAccessibleOrgBySlug({
									db: input.env.APP_DB,
									userId: input.personId,
									slug: orgSlug,
								}),
						)).orgId,
					},
				} as const
			}
			const orgs = yield* legacy(
				'verification.resolveClaimOrgId.listOrgsForPerson',
				() => listOrgsForPerson(input.env.APP_DB, input.personId),
			)
			const sole = orgs.length === 1 ? orgs[0] : null
			return {
				value: sole
					? { orgId: sole.id }
					: { message: 'Choose the organization this agent is for.' },
			} as const
		}).pipe(
			Effect.catchCause((cause2) =>
				Cause.hasInterrupts(cause2)
					? Effect.failCause(cause2)
					: Effect.gen(function* () {
							const error = Cause.squash(cause2)
							if (isOrgAuthorizeError(error))
								return { value: { message: error.message } } as const
							return yield* Effect.fail(error)
						}),
			),
		)
		return result1.value
	},
)

export const decideAgentClaimForPerson = Effect.fn(
	'verification.decideAgentClaimForPerson',
)(function* (input: {
	request: Request
	env: Env
	user: AgentClaimUser
	attemptToken: string | null
	userCode: string | null
	decision: 'approve' | 'deny'
	orgSlug: string | null
}): Effect.fn.Return<AgentClaimDecisionResult, unknown> {
	const row = yield* findOpenRegistration(input.env, input.attemptToken)
	if (!row) return { kind: 'not_found' }
	if (!emailMatches(row, input.user)) {
		return { kind: 'email_mismatch', claimEmail: row.claim_email }
	}
	const personId = personIdFromStored(input.user.personId)
	const ip = getRequestIp(input.request) ?? undefined
	if (input.decision === 'deny') {
		const denied = yield* decideAgentRegistration(input.env.APP_DB, {
			id: row.id,
			attemptId: row.attempt_id,
			decision: 'denied',
			userId: personId,
		})
		yield* Effect.forkDetach(
			legacy('verification.decideAgentClaimForPerson.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(input.env),
					category: 'oauth',
					action: 'agent_claim',
					result: 'success',
					email: input.user.email,
					ip,
					reason: 'denied',
				}),
			),
			{ startImmediately: true },
		)
		return denied ? { kind: 'denied' } : { kind: 'not_found' }
	}
	const verified = yield* isAccountEmailVerified({
		db: input.env.APP_DB,
		email: input.user.email,
		stableUserId: personId,
	})
	if (!verified) return { kind: 'email_unverified' }
	const code = yield* checkUserCode({ ...input, row })
	if (code.kind !== 'ok') return code
	const org = yield* resolveClaimOrgId({
		env: input.env,
		personId,
		orgSlug: input.orgSlug,
	})
	if ('message' in org) return { kind: 'org_error', message: org.message }
	const claimed = yield* decideAgentRegistration(input.env.APP_DB, {
		id: row.id,
		attemptId: row.attempt_id,
		decision: 'claimed',
		userId: personId,
		orgId: org.orgId,
	})
	yield* Effect.forkDetach(
		legacy('verification.decideAgentClaimForPerson.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(input.env),
				category: 'oauth',
				action: 'agent_claim',
				result: claimed ? 'success' : 'failure',
				email: input.user.email,
				ip,
				...(claimed ? {} : { reason: 'not_pending' }),
			}),
		),
		{ startImmediately: true },
	)
	return claimed ? { kind: 'approved' } : { kind: 'not_found' }
})
