import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { recordMarketingVerifiedAccount } from '#worker/newsletter/consent-outbox.ts'
import { scheduleFounderWelcomeEmail } from '#app/founder-welcome-email.ts'
import { maybeTagKitSubscriberOnSignup } from '#app/kit-signup.ts'
import {
	findSoftDeletedAccountsHoldingEmail,
	releaseSoftDeletedAccountsForEmail,
} from '#worker/identity/deleted-account-identity-release.ts'
import { invalidatePackageAppOwnerCache } from '#app/package-app-owner.ts'
import {
	firstTouchAttributionCreateFields,
	readFirstTouchAttributionFromCookie,
} from '#universal/first-touch-attribution.ts'
import { resolvePlanWrite } from '#universal/plans.ts'
import { resolveReferralCodeForSignup } from '#universal/referral-cookie.ts'
import { auditDatabaseFromEnv, logAuditEvent } from '#worker/audit-log.ts'
import { maybeGrantSignupWelcomeCredits } from '#worker/billing/signup-welcome-credits.ts'
import { getUniqueConstraintField } from '#worker/database-errors.ts'
import { createDb, usersTable } from '#worker/db.ts'
import {
	maybeJoinOfficialDiscordGuild,
	maybeSyncDiscordGuildRolesForUser,
} from '#worker/discord/guild-role.ts'
import { ensureDefaultEmailInbox } from '#worker/email/default-inbox.ts'
import { getPlatformEmailDomain } from '#worker/email/platform-address.ts'
import { attributeReferralAtSignup } from '#worker/entitlements/referral-program.ts'
import {
	allocateSignupIdentity,
	claimAccountEmail,
} from '#worker/identity/email-claims.ts'
import { isUsernameClaimedInIdentity } from '#worker/identity/generated-username.ts'
import { recordOnboardingFunnelEvent } from '#worker/identity/onboarding-funnel.ts'
import { assignUserRole } from '#worker/identity/permissions-db.ts'
import { scheduleUserCreatedEvent } from '#worker/identity/schedule-user-lifecycle-event.ts'
import { unusablePasswordHash } from '#worker/identity/usable-password.ts'
import {
	getEffectiveUsernameValidationError,
	normalizeUsername,
} from '#worker/identity/username.ts'
import { scheduleKitSubscriberSync } from '#worker/kit/subscriber-sync.ts'
import {
	mintPersonalOrgIdForSignup,
	provisionPersonalOrgForSignup,
	rollbackPersonalOrgAfterFailedSignup,
} from '#worker/orgs/signup-provision.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	personalOrgId,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OauthProviderId } from '#app/oauth-providers.ts'

const oauthNoUsablePasswordHash = unusablePasswordHash.oauthCreated

export type OauthSignupAccountFailureReason =
	| 'invalid_username'
	| 'username_exists'
	| 'former_email_claimed'
	| 'user_create_conflict'
	| 'default_role_assignment_failed'
	| 'email_claim_failed'
	| 'connection_create_failed'
	| 'connection_conflict'
	| 'org_provision_failed'

export type OauthSignupAccountResult =
	| {
			ok: true
			user: {
				id: number
				stable_user_id: string
				email: string
				username: string
			}
	  }
	| { ok: false; reason: OauthSignupAccountFailureReason }

/**
 * Create a user + personal org from a verified social identity and a chosen
 * permanent username. Callers hold the verified provider identity in
 * server-side pending state; this never trusts client-supplied email/provider ids.
 */
export const createOauthSignupAccount = Effect.fn(
	'oauth-signup-account.createOauthSignupAccount',
)(function* (input: {
	env: Env
	provider: OauthProviderId
	providerUserId: string
	providerDisplayName: string | null
	email: string
	username: string
	accessToken: string | null
	requestIp?: string
	path: string
	cookieHeader: string | null
	searchParams?: URLSearchParams
}): Effect.fn.Return<OauthSignupAccountResult, unknown> {
	const env = input.env
	const db = createDb(env.APP_DB)
	const email = input.email
	const username = normalizeUsername(input.username)
	const provider = input.provider
	const attribution = readFirstTouchAttributionFromCookie(input.cookieHeader)

	const usernameError = yield* getEffectiveUsernameValidationError(
		username,
		env,
	)
	if (usernameError) {
		return { ok: false, reason: 'invalid_username' }
	}
	// The provider verified this email, so its owner supersedes any
	// soft-deleted account still holding it (and may reclaim its handle).
	// Superseding is irreversible: reject a username held by anyone else first.
	const releasable = yield* findSoftDeletedAccountsHoldingEmail(
		env.APP_DB,
		email,
	)
	if (yield* isUsernameClaimedInIdentity(env.APP_DB, username)) {
		// Its own username, handle, or personal org slug is reclaimable.
		let heldOnlyByReleasable = false
		for (const account of releasable) {
			if (
				!(yield* isUsernameClaimedInIdentity(env.APP_DB, username, {
					exceptStableUserId: account.stableUserId,
					exceptOrgId: account.personalOrgId,
				}))
			) {
				heldOnlyByReleasable = true
				break
			}
		}
		if (!heldOnlyByReleasable) return { ok: false, reason: 'username_exists' }
	}
	yield* releaseSoftDeletedAccountsForEmail(env.APP_DB, email)
	if (yield* isUsernameClaimedInIdentity(env.APP_DB, username)) {
		return { ok: false, reason: 'username_exists' }
	}

	let stableUserId!: OwnerId
	let signupPersonalOrgId: OwnerId
	let newUser = null as {
		id: number
		stable_user_id: string
		email: string
		username: string
	} | null

	const rollbackNewUser = Effect.fn(
		'oauth-signup-account.createOauthSignupAccount.rollbackNewUser',
	)(function* (userId: number) {
		invalidatePackageAppOwnerCache({ stableUserId })
		yield* legacy(
			'oauth-signup-account.createOauthSignupAccount.rollbackNewUser.rollbackPersonalOrgAfterFailedSignup',
			() =>
				rollbackPersonalOrgAfterFailedSignup(
					env.APP_DB,
					stableUserId,
					signupPersonalOrgId,
				),
		)
		yield* Effect.gen(function* () {
			yield* d1(
				'oauth-signup-account.createOauthSignupAccount.rollbackNewUser.run',
				() =>
					env.APP_DB.prepare(
						`DELETE FROM users WHERE id = ?${andLiveDeletedAtSql()}`,
					)
						.bind(userId)
						.run(),
			).pipe(Effect.mapError(outboundCause))
		}).pipe(
			Effect.catchCause((cause2) =>
				Cause.hasInterrupts(cause2)
					? Effect.failCause(cause2)
					: Effect.sync(() => {
							const rollbackError = Cause.squash(cause2)
							console.error(
								'Failed to roll back OAuth-created user row:',
								rollbackError,
							)
						}),
			),
		)
	})

	const result3 = yield* Effect.gen(function* () {
		const allocated = yield* allocateSignupIdentity(env.APP_DB, email)
		if (!allocated.ok) {
			if (allocated.reason === 'former_email_claimed') {
				return { value: { ok: false, reason: 'former_email_claimed' } } as const
			}
			return { value: { ok: false, reason: 'user_create_conflict' } } as const
		}
		stableUserId = personalOrgId(allocated.stableUserId)
		signupPersonalOrgId = mintPersonalOrgIdForSignup()
		recordOnboardingFunnelEvent(env, {
			stage: 'signup_started',
			userId: stableUserId,
		})
		const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
		const createdUser = yield* outbound(
			'oauth-signup-account.createOauthSignupAccount.create',
			() =>
				db.create(
					usersTable,
					{
						username,
						email,
						stable_user_id: stableUserId,
						personal_org_id: signupPersonalOrgId,
						password_hash: oauthNoUsablePasswordHash,
						email_verified_at: createdAt,
						...firstTouchAttributionCreateFields(attribution),
						last_active_at: createdAt,
					},
					{ returnRow: true },
				),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
		newUser = {
			id: createdUser.id,
			stable_user_id: stableUserId,
			email,
			username,
		}
		yield* legacy(
			'oauth-signup-account.createOauthSignupAccount.provisionPersonalOrgForSignup',
			() =>
				provisionPersonalOrgForSignup(env.APP_DB, {
					stableUserId,
					orgId: signupPersonalOrgId,
					username,
					createdAt,
					plan: resolvePlanWrite(null),
					signupWelcomeCreditsPending: 1,
				}),
		)
	}).pipe(
		Effect.catchCause((cause4) =>
			Cause.hasInterrupts(cause4)
				? Effect.failCause(cause4)
				: Effect.gen(function* () {
						const error = Cause.squash(cause4)
						if (newUser) {
							yield* rollbackNewUser(newUser.id)
						}
						const uniqueField = getUniqueConstraintField(error)
						if (
							uniqueField === 'stable_user_id' ||
							uniqueField === 'personal_org_id'
						) {
							return {
								value: { ok: false, reason: 'former_email_claimed' },
							} as const
						}
						if (uniqueField === 'username') {
							return {
								value: { ok: false, reason: 'username_exists' },
							} as const
						}
						if (uniqueField) {
							return {
								value: { ok: false, reason: 'user_create_conflict' },
							} as const
						}
						return yield* Effect.fail(error)
					}),
		),
	)
	if (result3) return result3.value

	if (!newUser) {
		return { ok: false, reason: 'user_create_conflict' }
	}
	const createdUser = newUser

	let assigned = false
	yield* Effect.gen(function* () {
		;({ assigned } = yield* assignUserRole({
			db: env.APP_DB,
			userId: createdUser.id,
			roleName: 'user',
		}))
	}).pipe(
		Effect.catchCause((cause6) =>
			Cause.hasInterrupts(cause6)
				? Effect.failCause(cause6)
				: Effect.sync(() => {
						const error = Cause.squash(cause6)
						console.error(
							'Failed to assign default role at OAuth signup:',
							error,
						)
					}),
		),
	)
	if (!assigned) {
		yield* rollbackNewUser(createdUser.id)
		return { ok: false, reason: 'default_role_assignment_failed' }
	}

	const result7 = yield* Effect.gen(function* () {
		yield* claimAccountEmail(env.APP_DB, {
			userId: createdUser.id,
			email,
		})
	}).pipe(
		Effect.catchCause((cause8) =>
			Cause.hasInterrupts(cause8)
				? Effect.failCause(cause8)
				: Effect.gen(function* () {
						const error = Cause.squash(cause8)
						console.error('Failed to claim OAuth signup email:', error)
						yield* rollbackNewUser(createdUser.id)
						return {
							value: { ok: false, reason: 'email_claim_failed' },
						} as const
					}),
		),
	)
	if (result7) return result7.value

	const result9 = yield* Effect.gen(function* () {
		const inserted = yield* d1(
			'oauth-signup-account.createOauthSignupAccount.run',
			() =>
				env.APP_DB.prepare(
					`INSERT INTO oauth_connections (
				provider_name, provider_id, user_id, provider_display_name
			)
			 SELECT ?, ?, id, ?
			 FROM users
			 WHERE id = ? AND deleting_at IS NULL`,
				)
					.bind(
						provider,
						input.providerUserId,
						input.providerDisplayName,
						createdUser.id,
					)
					.run(),
		).pipe(Effect.mapError(outboundCause))
		if ((inserted.meta.changes ?? 0) !== 1) {
			yield* rollbackNewUser(createdUser.id)
			return {
				value: { ok: false, reason: 'connection_create_failed' },
			} as const
		}
	}).pipe(
		Effect.catchCause((cause10) =>
			Cause.hasInterrupts(cause10)
				? Effect.failCause(cause10)
				: Effect.gen(function* () {
						const error = Cause.squash(cause10)
						console.error('Failed to store OAuth connection at signup:', error)
						if (getUniqueConstraintField(error)) {
							yield* rollbackNewUser(createdUser.id)
							return {
								value: { ok: false, reason: 'connection_conflict' },
							} as const
						}
						yield* rollbackNewUser(createdUser.id)
						return {
							value: { ok: false, reason: 'connection_create_failed' },
						} as const
					}),
		),
	)
	if (result9) return result9.value

	if (provider === 'discord') {
		yield* legacy(
			'oauth-signup-account.createOauthSignupAccount.maybeJoinOfficialDiscordGuild',
			() =>
				maybeJoinOfficialDiscordGuild({
					env,
					discordUserId: input.providerUserId,
					accessToken: input.accessToken,
				}),
		)
		yield* legacy(
			'oauth-signup-account.createOauthSignupAccount.maybeSyncDiscordGuildRolesForUser',
			() =>
				maybeSyncDiscordGuildRolesForUser({
					env,
					userId: createdUser.id,
					discordUserId: input.providerUserId,
				}),
		)
	}

	const platformEmailDomain = getPlatformEmailDomain(env)
	if (platformEmailDomain) {
		yield* Effect.gen(function* () {
			yield* legacy(
				'oauth-signup-account.createOauthSignupAccount.ensureDefaultEmailInbox',
				() =>
					ensureDefaultEmailInbox({
						db: env.APP_DB,
						userId: signupPersonalOrgId,
						actorPersonId: stableUserId,
						username,
						domain: platformEmailDomain,
					}),
			)
		}).pipe(
			Effect.catchCause((cause12) =>
				Cause.hasInterrupts(cause12)
					? Effect.failCause(cause12)
					: Effect.sync(() => {
							const error = Cause.squash(cause12)
							console.warn(
								'Failed to provision default email inbox at OAuth signup:',
								error,
							)
						}),
			),
		)
	}

	yield* legacy(
		'oauth-signup-account.createOauthSignupAccount.maybeTagKitSubscriberOnSignup',
		() => maybeTagKitSubscriberOnSignup({ env, email }),
	)
	scheduleKitSubscriberSync({
		env,
		email,
		stableUserId,
	})
	yield* scheduleUserCreatedEvent({
		env,
		user: {
			id: stableUserId,
			username,
			email,
		},
		source: 'oauth',
		attribution,
	})
	scheduleFounderWelcomeEmail({ env, email, stableUserId })
	yield* legacy(
		'oauth-signup-account.createOauthSignupAccount.maybeGrantSignupWelcomeCredits',
		() =>
			maybeGrantSignupWelcomeCredits({
				db: env.APP_DB,
				userId: signupPersonalOrgId,
			}),
	)
	yield* Effect.gen(function* () {
		yield* legacy(
			'oauth-signup-account.createOauthSignupAccount.attributeReferralAtSignup',
			() =>
				attributeReferralAtSignup({
					db: env.APP_DB,
					refereeStableUserId: stableUserId,
					refereeUsername: username,
					referralCode: resolveReferralCodeForSignup({
						searchParams: input.searchParams ?? new URLSearchParams(),
						cookieHeader: input.cookieHeader,
					}),
				}),
		)
	}).pipe(
		Effect.catchCause((cause14) =>
			Cause.hasInterrupts(cause14)
				? Effect.failCause(cause14)
				: Effect.sync(() => {
						const error = Cause.squash(cause14)
						console.warn('referral-attribution-failed', error)
					}),
		),
	)

	yield* Effect.forkDetach(
		legacy('oauth-signup-account.createOauthSignupAccount.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'oauth_signup',
				result: 'success',
				email,
				ip: input.requestIp,
				path: input.path,
				reason: `provider=${provider}`,
			}),
		),
		{ startImmediately: true },
	)
	recordOnboardingFunnelEvent(env, {
		stage: 'signup_completed',
		userId: stableUserId,
	})
	recordOnboardingFunnelEvent(env, {
		stage: 'email_verified',
		userId: stableUserId,
	})
	yield* legacy(
		'oauth-signup-account.createOauthSignupAccount.recordMarketingVerifiedAccount',
		() => recordMarketingVerifiedAccount({ env, stableUserId }),
	)

	return { ok: true, user: newUser }
})
