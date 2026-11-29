import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { personalOrgIdFromUserRow } from '#worker/orgs/personal-org-id.ts'
import { findSoftDeletedAccountsHoldingEmail } from '#worker/identity/deleted-account-identity-release.ts'
import { createDeletedAccountReleaseVerification } from '#app/email-claim-release.ts'
import { authOperationResult } from './auth-operation-result.ts'
import { isUsablePasswordHash } from '#worker/identity/usable-password.ts'
import {
	findRestorableDeletedAccountByEmail,
	startAccountRecovery,
} from './account-recovery-operations.ts'
import { enum_, object, parseSafe, string } from 'remix/data-schema'
import {
	createAuthCookie,
	destroyAuthCookie,
	isSecureRequest,
} from '#app/auth-session.ts'
import { isTwoFactorEnabled } from '#worker/identity/two-factor.ts'
import {
	createVerifySessionCookie,
	setVerifySessionSecret,
} from '#app/verify-session.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { getUniqueConstraintField } from '#worker/database-errors.ts'
import { createEmailVerification } from '#app/email-verification.ts'
import {
	inspectVerificationEmailSend,
	VerificationEmailRefusedError,
} from '#app/verification-email-cap.ts'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import { assessAccountEmail } from '#worker/identity/account-email-policy.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'
import { assignUserRole } from '#worker/identity/permissions-db.ts'
import { isUsernameClaimedInIdentity } from '#worker/identity/generated-username.ts'
import {
	getEffectiveUsernameValidationError,
	normalizeUsername,
} from '#worker/identity/username.ts'
import { invalidatePackageAppOwnerCache } from '#app/package-app-owner.ts'
import { createDb, usersTable } from '#worker/db.ts'
import { upgradePasswordHashIfNeeded } from '#worker/password-upgrade.ts'
import { resolvePlanWrite } from '#universal/plans.ts'
import { ensureDefaultEmailInbox } from '#worker/email/default-inbox.ts'
import { getPlatformEmailDomain } from '#worker/email/platform-address.ts'
import {
	formerEmailClaimedSignupCode,
	formerEmailClaimedSignupMessage,
} from '#universal/email-claim-errors.ts'
import {
	allocateSignupIdentity,
	claimAccountEmail,
} from '#worker/identity/email-claims.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { recordOnboardingFunnelEvent } from '#worker/identity/onboarding-funnel.ts'
import {
	createPasswordHash,
	verifyPassword,
} from '@kody-internal/shared/password-hash.ts'
import { getPasswordPolicyError } from '@kody-internal/shared/password-policy.ts'
import { maybeTagKitSubscriberOnSignup } from '#app/kit-signup.ts'
import { scheduleKitSubscriberSync } from '#worker/kit/subscriber-sync.ts'
import { checkPublicFormProtection } from '#app/public-form-protection.ts'
import {
	firstTouchAttributionCreateFields,
	readFirstTouchAttributionFromCookie,
	serializeFirstTouchAttributionCookie,
} from '#universal/first-touch-attribution.ts'
import {
	resolveReferralCodeForSignup,
	serializeReferralCookie,
} from '#universal/referral-cookie.ts'
import { touchLastActiveAt } from '#worker/identity/activation-stamps.ts'
import { scheduleUserCreatedEvent } from '#worker/identity/schedule-user-lifecycle-event.ts'
import {
	maybeGrantSignupWelcomeCredits,
	reconcileSignupWelcomeCreditsIfPending,
} from '#worker/billing/signup-welcome-credits.ts'
import { attributeReferralAtSignup } from '#worker/entitlements/referral-program.ts'
import {
	mintPersonalOrgIdForSignup,
	provisionPersonalOrgForSignup,
	rollbackPersonalOrgAfterFailedSignup,
} from '#worker/orgs/signup-provision.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
const authModes = ['login', 'signup'] as const
type AuthMode = (typeof authModes)[number]

const authRequestSchema = object({
	email: string(),
	password: string(),
	mode: enum_(authModes),
})

const dummyPasswordHash =
	'pbkdf2_sha256$100000$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000'

function signupUniqueConflict(
	uniqueField: 'email' | 'username' | 'stable_user_id' | 'personal_org_id',
) {
	switch (uniqueField) {
		case 'username':
			return {
				reason: 'username_exists',
				error: 'Username already registered.',
			}
		case 'email':
			return {
				reason: 'email_exists',
				error: 'Email already registered.',
			}
		case 'stable_user_id':
		case 'personal_org_id':
			return {
				reason: 'former_email_claimed',
				error: formerEmailClaimedSignupMessage,
			}
		default: {
			const exhaustive: never = uniqueField
			throw new Error(`Unhandled unique field: ${String(exhaustive)}`)
		}
	}
}

function signupAcceptedBody(mode: AuthMode) {
	return {
		ok: true,
		mode,
		emailVerificationRequired: true,
		message: 'Check your email to verify your account.',
	}
}

export const authenticateWebsite = Effect.fn(
	'auth-operations.authenticateWebsite',
)(function* ({
	env,
	request,
	url,
	body,
}: {
	env: Env
	request: Request
	url: URL
	body: Record<string, unknown>
}) {
	const db = createDb(env.APP_DB)

	const protection = yield* legacy(
		'auth-operations.authenticateWebsite.checkPublicFormProtection',
		() =>
			checkPublicFormProtection({
				env,
				request,
				body:
					typeof body === 'object' && body !== null
						? (body as Record<string, unknown>)
						: {},
			}),
	)
	if (!protection.ok)
		return authOperationResult({ error: protection.error }, 400)

	const parsedBody = parseSafe(authRequestSchema, body)
	if (!parsedBody.success) {
		return authOperationResult(
			{ error: 'Invalid request body.' },
			{ status: 400 },
		)
	}

	const normalizedEmail = normalizeEmail(parsedBody.value.email)
	const normalizedPassword = parsedBody.value.password
	const normalizedMode: AuthMode = parsedBody.value.mode
	const normalizedUsername = normalizeUsername(
		typeof body === 'object' && body !== null
			? (body as Record<string, unknown>).username
			: undefined,
	)
	const signupAttribution =
		normalizedMode === 'signup'
			? readFirstTouchAttributionFromCookie(request.headers.get('Cookie'))
			: null
	const rememberMeValue =
		typeof body === 'object' && body !== null
			? (body as Record<string, unknown>).rememberMe
			: undefined
	const signupRedirectTo =
		normalizedMode === 'signup' &&
		typeof body === 'object' &&
		body !== null &&
		typeof (body as Record<string, unknown>).redirectTo === 'string'
			? normalizeRedirectTo(
					(body as Record<string, unknown>).redirectTo as string,
				)
			: null
	const requestIp = getRequestIp(request) ?? undefined
	if (rememberMeValue !== undefined && typeof rememberMeValue !== 'boolean') {
		return authOperationResult(
			{ error: 'Invalid request body.' },
			{ status: 400 },
		)
	}
	const rememberMe = normalizedMode === 'login' && rememberMeValue === true

	if (!normalizedEmail || !normalizedPassword) {
		yield* Effect.forkDetach(
			legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'authenticate',
					result: 'failure',
					email: normalizedEmail || undefined,
					ip: requestIp,
					path: url.pathname,
					reason: 'missing_fields',
				}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{ error: 'Email, password, and mode are required.' },
			{ status: 400 },
		)
	}
	if (normalizedMode === 'signup') {
		const usernameError = yield* getEffectiveUsernameValidationError(
			normalizedUsername,
			env,
		)
		if (usernameError) {
			yield* Effect.forkDetach(
				legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'signup',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
						reason: 'invalid_username',
					}),
				),
				{ startImmediately: true },
			)
			return authOperationResult({ error: usernameError }, { status: 400 })
		}
		const passwordError = getPasswordPolicyError(normalizedPassword)
		if (passwordError) {
			yield* Effect.forkDetach(
				legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'signup',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
						reason: 'weak_password',
					}),
				),
				{ startImmediately: true },
			)
			return authOperationResult({ error: passwordError }, { status: 400 })
		}
	}

	if (normalizedMode === 'signup') {
		// A soft-deleted account still holds this email. A password signup does
		// not prove the address, so mail a release link instead of superseding
		// it; same response as any accepted signup.
		const [deletedHolder] = yield* findSoftDeletedAccountsHoldingEmail(
			env.APP_DB,
			normalizedEmail,
		)
		if (deletedHolder) {
			yield* Effect.gen(function* () {
				yield* legacy(
					'auth-operations.authenticateWebsite.createDeletedAccountReleaseVerification',
					() =>
						createDeletedAccountReleaseVerification({
							env,
							deletedUserId: deletedHolder.id,
							email: normalizedEmail,
							requestUrl: url,
						}),
				)
			}).pipe(
				Effect.catchCause((cause2) =>
					Cause.hasInterrupts(cause2)
						? Effect.failCause(cause2)
						: Effect.sync(() => {
								const error = Cause.squash(cause2)
								console.warn('deleted-account-release-email-failed', error)
							}),
				),
			)
			yield* Effect.forkDetach(
				legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'signup',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
						reason: 'deleted_account_holds_email',
					}),
				),
				{ startImmediately: true },
			)
			return authOperationResult(signupAcceptedBody(normalizedMode))
		}

		if (yield* isUsernameClaimedInIdentity(env.APP_DB, normalizedUsername)) {
			yield* Effect.forkDetach(
				legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'signup',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
						reason: 'username_exists',
					}),
				),
				{ startImmediately: true },
			)
			return authOperationResult(
				{ error: 'Username already registered.' },
				{ status: 409 },
			)
		}

		const emailDecision = yield* assessAccountEmail(normalizedEmail, {
			allowExampleDomain: isNonProductionRuntime(env),
		})
		if (!emailDecision.ok) {
			yield* Effect.forkDetach(
				legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'signup',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
						reason: emailDecision.code,
					}),
				),
				{ startImmediately: true },
			)
			return authOperationResult(
				{
					error: emailDecision.error,
					code: emailDecision.code,
					...(emailDecision.suggestion
						? { suggestion: emailDecision.suggestion }
						: {}),
				},
				{ status: 400 },
			)
		}

		const verificationSend = yield* legacy(
			'auth-operations.authenticateWebsite.inspectVerificationEmailSend',
			() =>
				inspectVerificationEmailSend({
					db: env.APP_DB,
					email: emailDecision.email,
				}),
		)
		if (!verificationSend.ok) {
			yield* Effect.forkDetach(
				legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'signup',
						result:
							verificationSend.code === 'verification_email_cap'
								? 'rate_limited'
								: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
						reason: verificationSend.code,
					}),
				),
				{ startImmediately: true },
			)
			return authOperationResult(
				{
					error: verificationSend.error,
					code: verificationSend.code,
				},
				{
					status: verificationSend.status,
					headers:
						verificationSend.retryAfterSeconds == null
							? undefined
							: {
									'Retry-After': String(verificationSend.retryAfterSeconds),
								},
				},
			)
		}

		const passwordHash = yield* legacy(
			'auth-operations.authenticateWebsite.createPasswordHash',
			() => createPasswordHash(normalizedPassword),
		)

		// Same body and status as a fresh signup so the endpoint does
		// not confirm which addresses hold accounts. Nothing is created
		// or sent.
		const existingUser = yield* outbound(
			'auth-operations.authenticateWebsite.findOne',
			() =>
				db.findOne(usersTable, {
					where: { email: normalizedEmail },
				}),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
		if (existingUser && !existingUser.deleted_at) {
			yield* Effect.forkDetach(
				legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'signup',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
						reason: 'email_exists',
					}),
				),
				{ startImmediately: true },
			)
			return authOperationResult(signupAcceptedBody(normalizedMode))
		}

		const allocated = yield* allocateSignupIdentity(env.APP_DB, normalizedEmail)
		if (allocated.ok) {
			recordOnboardingFunnelEvent(env, {
				stage: 'signup_started',
				userId: allocated.stableUserId,
			})
		}
		if (!allocated.ok) {
			if (allocated.reason === 'current_email') {
				yield* Effect.forkDetach(
					legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
						logAuditEvent({
							db: auditDatabaseFromEnv(env),
							category: 'auth',
							action: 'signup',
							result: 'failure',
							email: normalizedEmail,
							ip: requestIp,
							path: url.pathname,
							reason: 'email_exists',
						}),
					),
					{ startImmediately: true },
				)
				return authOperationResult(signupAcceptedBody(normalizedMode))
			}
			yield* Effect.forkDetach(
				legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'signup',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
						reason: 'former_email_claimed',
					}),
				),
				{ startImmediately: true },
			)
			return authOperationResult(
				{
					error: formerEmailClaimedSignupMessage,
					code: formerEmailClaimedSignupCode,
				},
				{ status: 409 },
			)
		}

		let record = null as {
			id: number
			stableUserId: string
			personalOrgId: string
		} | null
		const signupCreatedAt = new Date(
			yield* Clock.currentTimeMillis,
		).toISOString()
		const result3 = yield* Effect.gen(function* () {
			const stableUserId = allocated.stableUserId
			const personalOrgId = mintPersonalOrgIdForSignup()
			const createdAt = signupCreatedAt
			const createdUser = yield* outbound(
				'auth-operations.authenticateWebsite.create',
				() =>
					db.create(
						usersTable,
						{
							username: normalizedUsername,
							email: normalizedEmail,
							stable_user_id: stableUserId,
							personal_org_id: personalOrgId,
							password_hash: passwordHash,
							...firstTouchAttributionCreateFields(signupAttribution),
							last_active_at: createdAt,
							...(typeof body === 'object' &&
							body !== null &&
							(body as Record<string, unknown>).marketingEmailOptIn === true
								? {
										marketing_email_opt_in: 1,
										marketing_email_opt_in_updated_at: createdAt,
										marketing_email_opt_in_source: 'signup',
									}
								: {}),
						},
						{
							returnRow: true,
						},
					),
				{ timeout: 5000 },
			).pipe(Effect.mapError(outboundCause))
			record = { id: createdUser.id, stableUserId, personalOrgId }
		}).pipe(
			Effect.catchCause((cause4) =>
				Cause.hasInterrupts(cause4)
					? Effect.failCause(cause4)
					: Effect.gen(function* () {
							const error = Cause.squash(cause4)
							const uniqueField = getUniqueConstraintField(error)
							if (
								uniqueField === 'email' ||
								uniqueField === 'username' ||
								uniqueField === 'stable_user_id' ||
								uniqueField === 'personal_org_id'
							) {
								const conflict = signupUniqueConflict(uniqueField)
								yield* Effect.forkDetach(
									legacy(
										'auth-operations.authenticateWebsite.logAuditEvent',
										() =>
											logAuditEvent({
												db: auditDatabaseFromEnv(env),
												category: 'auth',
												action: 'signup',
												result: 'failure',
												email: normalizedEmail,
												ip: requestIp,
												path: url.pathname,
												reason: conflict.reason,
											}),
									),
									{ startImmediately: true },
								)
								// A concurrent signup that lost the race on `email` must not
								// leak the address either; only public identifiers get a 409.
								if (uniqueField === 'email') {
									return {
										value: authOperationResult(
											signupAcceptedBody(normalizedMode),
										),
									} as const
								}
								return {
									value: authOperationResult(
										uniqueField === 'stable_user_id' ||
											uniqueField === 'personal_org_id'
											? {
													error: conflict.error,
													code: formerEmailClaimedSignupCode,
												}
											: { error: conflict.error },
										{ status: 409 },
									),
								} as const
							}
							return yield* Effect.fail(error)
						}),
			),
		)
		if (result3) return result3.value
		if (!record) {
			yield* Effect.forkDetach(
				legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'signup',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
						reason: 'insert_failed',
					}),
				),
				{ startImmediately: true },
			)
			return authOperationResult(
				{ error: 'Unable to create account.' },
				{ status: 500 },
			)
		}

		const signupUser = record
		const result5 = yield* Effect.gen(function* () {
			yield* legacy(
				'auth-operations.authenticateWebsite.provisionPersonalOrgForSignup',
				() =>
					provisionPersonalOrgForSignup(env.APP_DB, {
						stableUserId: signupUser.stableUserId,
						orgId: signupUser.personalOrgId,
						username: normalizedUsername,
						createdAt: signupCreatedAt,
						plan: resolvePlanWrite(null),
						signupWelcomeCreditsPending: 1,
					}),
			)
		}).pipe(
			Effect.catchCause((cause6) =>
				Cause.hasInterrupts(cause6)
					? Effect.failCause(cause6)
					: Effect.gen(function* () {
							const error = Cause.squash(cause6)
							console.error(
								'Failed to provision personal org at signup:',
								error,
							)
							invalidatePackageAppOwnerCache({
								stableUserId: signupUser.stableUserId,
							})
							yield* Effect.gen(function* () {
								yield* legacy(
									'auth-operations.authenticateWebsite.rollbackPersonalOrgAfterFailedSignup',
									() =>
										rollbackPersonalOrgAfterFailedSignup(
											env.APP_DB,
											signupUser.stableUserId,
											signupUser.personalOrgId,
										),
								)
								yield* d1('auth-operations.authenticateWebsite.run', () =>
									env.APP_DB.prepare(
										`DELETE FROM users WHERE id = ?${andLiveDeletedAtSql()}`,
									)
										.bind(signupUser.id)
										.run(),
								).pipe(Effect.mapError(outboundCause))
							}).pipe(
								Effect.catchCause((cause8) =>
									Cause.hasInterrupts(cause8)
										? Effect.failCause(cause8)
										: Effect.sync(() => {
												const deleteError = Cause.squash(cause8)
												console.error(
													'Failed to remove user row after org provision failure:',
													deleteError,
												)
											}),
								),
							)
							yield* Effect.forkDetach(
								legacy(
									'auth-operations.authenticateWebsite.logAuditEvent',
									() =>
										logAuditEvent({
											db: auditDatabaseFromEnv(env),
											category: 'auth',
											action: 'signup',
											result: 'failure',
											email: normalizedEmail,
											ip: requestIp,
											path: url.pathname,
											reason: 'org_provision_failed',
										}),
								),
								{ startImmediately: true },
							)
							return {
								value: authOperationResult(
									{ error: 'Unable to create account.' },
									{ status: 500 },
								),
							} as const
						}),
			),
		)
		if (result5) return result5.value

		const removeFailedSignupUser = Effect.fn(
			'auth-operations.authenticateWebsite.removeFailedSignupUser',
		)(function* () {
			invalidatePackageAppOwnerCache({
				stableUserId: signupUser.stableUserId,
			})
			yield* legacy(
				'auth-operations.authenticateWebsite.removeFailedSignupUser.rollbackPersonalOrgAfterFailedSignup',
				() =>
					rollbackPersonalOrgAfterFailedSignup(
						env.APP_DB,
						signupUser.stableUserId,
						signupUser.personalOrgId,
					),
			)
			yield* d1(
				'auth-operations.authenticateWebsite.removeFailedSignupUser.run',
				() =>
					env.APP_DB.prepare(
						`DELETE FROM users WHERE id = ?${andLiveDeletedAtSql()}`,
					)
						.bind(signupUser.id)
						.run(),
			).pipe(Effect.mapError(outboundCause))
		})

		// INSERT OR IGNORE affects zero rows when the seeded `user` role is
		// missing (partial migration). Fail loudly rather than creating an
		// account with no roles or permissions.
		let assigned = false
		yield* Effect.gen(function* () {
			;({ assigned } = yield* assignUserRole({
				db: env.APP_DB,
				userId: signupUser.id,
				roleName: 'user',
			}))
		}).pipe(
			Effect.catchCause((cause10) =>
				Cause.hasInterrupts(cause10)
					? Effect.failCause(cause10)
					: Effect.sync(() => {
							const error = Cause.squash(cause10)
							console.error('Failed to assign default role at signup:', error)
						}),
			),
		)
		if (!assigned) {
			// Remove the just-created user row so the signup can be retried;
			// otherwise the email/username would be stuck as "already
			// registered" on an account that has no roles.
			yield* Effect.gen(function* () {
				yield* removeFailedSignupUser()
			}).pipe(
				Effect.catchCause((cause12) =>
					Cause.hasInterrupts(cause12)
						? Effect.failCause(cause12)
						: Effect.sync(() => {
								const error = Cause.squash(cause12)
								console.error(
									'Failed to remove user row after role assignment failure:',
									error,
								)
							}),
				),
			)
			yield* Effect.forkDetach(
				legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'signup',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
						reason: 'default_role_assignment_failed',
					}),
				),
				{ startImmediately: true },
			)
			return authOperationResult(
				{ error: 'Unable to create account.' },
				{ status: 500 },
			)
		}

		const result13 = yield* Effect.gen(function* () {
			yield* claimAccountEmail(env.APP_DB, {
				userId: signupUser.id,
				email: normalizedEmail,
			})
		}).pipe(
			Effect.catchCause((cause14) =>
				Cause.hasInterrupts(cause14)
					? Effect.failCause(cause14)
					: Effect.gen(function* () {
							const error = Cause.squash(cause14)
							console.error('Failed to claim signup email:', error)
							yield* Effect.gen(function* () {
								yield* removeFailedSignupUser()
							}).pipe(
								Effect.catchCause((cause16) =>
									Cause.hasInterrupts(cause16)
										? Effect.failCause(cause16)
										: Effect.sync(() => {
												const deleteError = Cause.squash(cause16)
												console.error(
													'Failed to remove user row after email claim failure:',
													deleteError,
												)
											}),
								),
							)
							yield* Effect.forkDetach(
								legacy(
									'auth-operations.authenticateWebsite.logAuditEvent',
									() =>
										logAuditEvent({
											db: auditDatabaseFromEnv(env),
											category: 'auth',
											action: 'signup',
											result: 'failure',
											email: normalizedEmail,
											ip: requestIp,
											path: url.pathname,
											reason: 'email_claim_failed',
										}),
								),
								{ startImmediately: true },
							)
							return {
								value: authOperationResult(
									{ error: 'Unable to create account.' },
									{ status: 500 },
								),
							} as const
						}),
			),
		)
		if (result13) return result13.value

		const result17 = yield* Effect.gen(function* () {
			yield* legacy(
				'auth-operations.authenticateWebsite.createEmailVerification',
				() =>
					createEmailVerification({
						env,
						userId: signupUser.id,
						email: normalizedEmail,
						requestUrl: url,
						redirectTo: signupRedirectTo,
					}),
			)
		}).pipe(
			Effect.catchCause((cause18) =>
				Cause.hasInterrupts(cause18)
					? Effect.failCause(cause18)
					: Effect.gen(function* () {
							const error = Cause.squash(cause18)
							console.error(
								'Failed to create email verification at signup:',
								error,
							)
							yield* Effect.gen(function* () {
								yield* removeFailedSignupUser()
							}).pipe(
								Effect.catchCause((cause20) =>
									Cause.hasInterrupts(cause20)
										? Effect.failCause(cause20)
										: Effect.sync(() => {
												const deleteError = Cause.squash(cause20)
												console.error(
													'Failed to remove user row after verification setup failure:',
													deleteError,
												)
											}),
								),
							)
							if (error instanceof VerificationEmailRefusedError) {
								yield* Effect.forkDetach(
									legacy(
										'auth-operations.authenticateWebsite.logAuditEvent',
										() =>
											logAuditEvent({
												db: auditDatabaseFromEnv(env),
												category: 'auth',
												action: 'signup',
												result:
													error.code === 'verification_email_cap'
														? 'rate_limited'
														: 'failure',
												email: normalizedEmail,
												ip: requestIp,
												path: url.pathname,
												reason: error.code,
											}),
									),
									{ startImmediately: true },
								)
								return {
									value: authOperationResult(
										{ error: error.message, code: error.code },
										{
											status: error.status,
											headers:
												error.retryAfterSeconds == null
													? undefined
													: { 'Retry-After': String(error.retryAfterSeconds) },
										},
									),
								} as const
							}
							yield* Effect.forkDetach(
								legacy(
									'auth-operations.authenticateWebsite.logAuditEvent',
									() =>
										logAuditEvent({
											db: auditDatabaseFromEnv(env),
											category: 'auth',
											action: 'signup',
											result: 'failure',
											email: normalizedEmail,
											ip: requestIp,
											path: url.pathname,
											reason: 'email_verification_setup_failed',
										}),
								),
								{ startImmediately: true },
							)
							return {
								value: authOperationResult(
									{
										error:
											'Unable to send the verification email. Please try signing up again.',
									},
									{ status: 500 },
								),
							} as const
						}),
			),
		)
		if (result17) return result17.value

		// Best-effort: the automatic {username}@<platform domain> inbox is
		// also provisioned on first inbound mail, so a failure here must
		// not fail the signup.
		const platformEmailDomain = getPlatformEmailDomain(env)
		if (platformEmailDomain) {
			yield* Effect.gen(function* () {
				yield* legacy(
					'auth-operations.authenticateWebsite.ensureDefaultEmailInbox',
					() =>
						ensureDefaultEmailInbox({
							db: env.APP_DB,
							userId: signupUser.personalOrgId,
							actorPersonId: signupUser.stableUserId,
							username: normalizedUsername,
							domain: platformEmailDomain,
						}),
				)
			}).pipe(
				Effect.catchCause((cause22) =>
					Cause.hasInterrupts(cause22)
						? Effect.failCause(cause22)
						: Effect.sync(() => {
								const error = Cause.squash(cause22)
								console.warn(
									'Failed to provision default email inbox at signup:',
									error,
								)
							}),
				),
			)
		}

		// Best-effort: if this email is already in Kit,
		// add signed_up::kody without removing other tags.
		yield* legacy(
			'auth-operations.authenticateWebsite.maybeTagKitSubscriberOnSignup',
			() =>
				maybeTagKitSubscriberOnSignup({
					env,
					email: normalizedEmail,
				}),
		)
		scheduleKitSubscriberSync({
			env,
			email: normalizedEmail,
			stableUserId: signupUser.stableUserId,
		})
		yield* scheduleUserCreatedEvent({
			env,
			user: {
				id: signupUser.stableUserId,
				username: normalizedUsername,
				email: normalizedEmail,
			},
			source: 'signup',
			attribution: signupAttribution,
		})
		yield* legacy(
			'auth-operations.authenticateWebsite.maybeGrantSignupWelcomeCredits',
			() =>
				maybeGrantSignupWelcomeCredits({
					db: env.APP_DB,
					userId: signupUser.personalOrgId,
				}),
		)
		yield* Effect.gen(function* () {
			yield* legacy(
				'auth-operations.authenticateWebsite.attributeReferralAtSignup',
				() =>
					attributeReferralAtSignup({
						db: env.APP_DB,
						refereeStableUserId: signupUser.stableUserId,
						refereeUsername: normalizedUsername,
						referralCode: resolveReferralCodeForSignup({
							body:
								typeof body === 'object' && body !== null ? body : undefined,
							cookieHeader: request.headers.get('Cookie'),
						}),
					}),
			)
		}).pipe(
			Effect.catchCause((cause24) =>
				Cause.hasInterrupts(cause24)
					? Effect.failCause(cause24)
					: Effect.sync(() => {
							const error = Cause.squash(cause24)
							console.warn('referral-attribution-failed', error)
						}),
			),
		)

		const secure = isSecureRequest(request)
		const cookie = yield* legacy(
			'auth-operations.authenticateWebsite.createAuthCookie',
			() =>
				createAuthCookie(
					{
						stableUserId: signupUser.stableUserId,
						email: normalizedEmail,
						rememberMe: false,
					},
					secure,
				),
		)
		yield* Effect.forkDetach(
			legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'signup',
					result: 'success',
					email: normalizedEmail,
					ip: requestIp,
					path: url.pathname,
				}),
			),
			{ startImmediately: true },
		)
		recordOnboardingFunnelEvent(env, {
			stage: 'signup_completed',
			userId: signupUser.stableUserId,
		})
		const headers = new Headers()
		headers.append('Set-Cookie', cookie)
		headers.append(
			'Set-Cookie',
			serializeReferralCookie({ code: null, secure }),
		)
		headers.append(
			'Set-Cookie',
			serializeFirstTouchAttributionCookie({ attribution: null, secure }),
		)
		return authOperationResult(signupAcceptedBody(normalizedMode), { headers })
	}

	const userRecord = yield* outbound(
		'auth-operations.authenticateWebsite.findOne',
		() =>
			db.findOne(usersTable, {
				where: { email: normalizedEmail },
			}),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	const liveUserRecord = userRecord?.deleted_at ? null : userRecord
	// One derivation for every address, so timing does not tell a deleted
	// account from an unknown one.
	const storedHash =
		userRecord && isUsablePasswordHash(userRecord.password_hash)
			? userRecord.password_hash
			: null
	const passwordMatches =
		(yield* legacy('auth-operations.authenticateWebsite.verifyPassword', () =>
			verifyPassword(normalizedPassword, storedHash ?? dummyPasswordHash),
		)) && storedHash !== null
	const passwordValid = Boolean(liveUserRecord) && passwordMatches
	if (userRecord?.deleted_at && passwordMatches) {
		// A correct password for a deleted account opens the restore page,
		// never a session. A wrong one reads as any other failed sign-in.
		const restorable = yield* findRestorableDeletedAccountByEmail(
			env.APP_DB,
			normalizedEmail,
		)
		if (restorable && restorable.id === userRecord.id) {
			const headers = new Headers()
			for (const cookie of yield* startAccountRecovery({
				env,
				request,
				account: restorable,
				proof: 'password',
				rememberMe,
			})) {
				headers.append('Set-Cookie', cookie)
			}
			return authOperationResult(
				{ ok: true, mode: normalizedMode, accountRestoreRequired: true },
				{ headers },
			)
		}
	}
	if (!liveUserRecord || !passwordValid) {
		yield* Effect.forkDetach(
			legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'login',
					result: 'failure',
					email: normalizedEmail,
					ip: requestIp,
					path: url.pathname,
					reason: 'invalid_credentials',
				}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{ error: 'Invalid email or password.' },
			{ status: 401 },
		)
	}

	yield* Effect.gen(function* () {
		yield* upgradePasswordHashIfNeeded(
			db,
			liveUserRecord.id,
			normalizedPassword,
			liveUserRecord.password_hash,
		)
	}).pipe(
		Effect.catchCause((cause26) =>
			Cause.hasInterrupts(cause26)
				? Effect.failCause(cause26)
				: Effect.sync(() => {
						// A failed hash upgrade must never block an otherwise valid login.
					}),
		),
	)

	// Two-factor accounts get a short-lived pending cookie instead of a
	// session; the real session cookie is only issued once the TOTP code
	// passes at POST /verify/2fa.json.
	if (yield* isTwoFactorEnabled(env.APP_DB, liveUserRecord.id)) {
		setVerifySessionSecret(env.COOKIE_SECRET)
		const secure = isSecureRequest(request)
		const verifyCookie = yield* legacy(
			'auth-operations.authenticateWebsite.createVerifySessionCookie',
			() =>
				createVerifySessionCookie(
					{
						stableUserId: personIdFromStored(liveUserRecord.stable_user_id),
						email: normalizedEmail,
						rememberMe,
					},
					secure,
				),
		)
		yield* Effect.forkDetach(
			legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'login_2fa_challenge',
					result: 'success',
					email: normalizedEmail,
					ip: requestIp,
					path: url.pathname,
				}),
			),
			{ startImmediately: true },
		)
		const headers = new Headers()
		headers.append('Set-Cookie', verifyCookie)
		// A pre-existing session must not stay usable while the second
		// factor is still pending for this new login.
		headers.append(
			'Set-Cookie',
			yield* legacy(
				'auth-operations.authenticateWebsite.destroyAuthCookie',
				() => destroyAuthCookie(secure),
			),
		)
		return authOperationResult(
			{ ok: true, mode: normalizedMode, requiresTwoFactor: true },
			{ headers },
		)
	}

	const stableUserId = personIdFromStored(liveUserRecord.stable_user_id)
	const cookie = yield* legacy(
		'auth-operations.authenticateWebsite.createAuthCookie',
		() =>
			createAuthCookie(
				{
					stableUserId,
					email: normalizedEmail,
					rememberMe,
				},
				isSecureRequest(request),
			),
	)
	yield* touchLastActiveAt(env.APP_DB, {
		stableUserId,
	})
	yield* legacy(
		'auth-operations.authenticateWebsite.reconcileSignupWelcomeCreditsIfPending',
		() =>
			reconcileSignupWelcomeCreditsIfPending({
				db: env.APP_DB,
				userId: personalOrgIdFromUserRow(liveUserRecord),
			}),
	)
	yield* Effect.forkDetach(
		legacy('auth-operations.authenticateWebsite.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'login',
				result: 'success',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
			}),
		),
		{ startImmediately: true },
	)
	return authOperationResult(
		{ ok: true, mode: normalizedMode },
		{
			headers: {
				'Set-Cookie': cookie,
			},
		},
	)
})
