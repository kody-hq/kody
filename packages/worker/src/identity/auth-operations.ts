import { setNotificationPreferences } from '#worker/notifications/preferences.ts'
import { personalOrgIdFromUserRow } from '#worker/orgs/personal-org-id.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { findSoftDeletedAccountsHoldingEmail } from '#worker/identity/deleted-account-identity-release.ts'
import { createDeletedAccountReleaseVerification } from '#app/email-claim-release.ts'
import { authOperationResult } from './auth-operation-result.ts'
import { isUsablePasswordHash } from '#worker/identity/usable-password.ts'
import { deletedAccountAddMessage } from '#universal/account-switching.ts'
import {
	findRestorableDeletedAccountByEmail,
	startAccountRecovery,
} from './account-recovery-operations.ts'
import { enum_, object, parseSafe, string } from 'remix/data-schema'
import {
	isSecureRequest,
	setAuthSessionSecret,
	type AuthSession,
} from '#app/auth-session.ts'
import {
	browserAccountChangedMessage,
	clearBrowserSessionForLogin,
} from '#app/auth-session-revocation.ts'
import {
	clearAddAccountIntent,
	hasAddAccountIntent,
} from '#app/account-switch-cookies.ts'
import {
	BrowserAccountAddError,
	issueBrowserSession,
	withBrowserAccountAdd,
} from '#app/browser-account-switch.ts'
import { isTwoFactorEnabled } from '#worker/identity/two-factor.ts'
import {
	createVerifySessionCookie,
	setVerifySessionSecret,
} from '#app/verify-session.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	deferAuditEvent,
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

export async function authenticateWebsite(input: {
	env: Env
	request: Request
	url: URL
	body: Record<string, unknown>
}) {
	const { request, env, body } = input
	if (body?.addAccount === 'true' || body?.addAccount === true)
		return withBrowserAccountAdd(request, env, true, (adding) =>
			runWebsiteAuthentication({ ...input, adding }),
		)
	setAuthSessionSecret(env.COOKIE_SECRET)
	const result = await runWebsiteAuthentication({
		...input,
		adding: false,
	}).catch((error) => {
		if (!(error instanceof BrowserAccountAddError)) throw error
		return authOperationResult({ error: error.message }, 409)
	})
	if (hasAddAccountIntent(request))
		result.headers.append(
			'Set-Cookie',
			await clearAddAccountIntent(request, env.COOKIE_SECRET),
		)
	return result
}

async function runWebsiteAuthentication({
	env,
	request,
	url,
	body,
	adding,
}: {
	env: Env
	request: Request
	url: URL
	body: Record<string, unknown>
	adding: boolean
}) {
	const db = createDb(env.APP_DB)
	const issueSession = (session: AuthSession) =>
		issueBrowserSession(request, env, session, { ignoreAddIntent: !adding })

	const protection = await checkPublicFormProtection({
		env,
		request,
		body:
			typeof body === 'object' && body !== null
				? (body as Record<string, unknown>)
				: {},
	})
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
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'auth',
			action: 'authenticate',
			result: 'failure',
			email: normalizedEmail || undefined,
			ip: requestIp,
			path: url.pathname,
			reason: 'missing_fields',
		})
		return authOperationResult(
			{ error: 'Email, password, and mode are required.' },
			{ status: 400 },
		)
	}
	if (normalizedMode === 'signup') {
		const usernameError = await getEffectiveUsernameValidationError(
			normalizedUsername,
			env,
		)
		if (usernameError) {
			deferAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'signup',
				result: 'failure',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
				reason: 'invalid_username',
			})
			return authOperationResult({ error: usernameError }, { status: 400 })
		}
		const passwordError = getPasswordPolicyError(normalizedPassword)
		if (passwordError) {
			deferAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'signup',
				result: 'failure',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
				reason: 'weak_password',
			})
			return authOperationResult({ error: passwordError }, { status: 400 })
		}
	}

	if (normalizedMode === 'signup') {
		// A soft-deleted account still holds this email. A password signup does
		// not prove the address, so mail a release link instead of superseding
		// it; same response as any accepted signup.
		const [deletedHolder] = await findSoftDeletedAccountsHoldingEmail(
			env.APP_DB,
			normalizedEmail,
		)
		if (deletedHolder) {
			try {
				await createDeletedAccountReleaseVerification({
					env,
					deletedUserId: deletedHolder.id,
					email: normalizedEmail,
					requestUrl: url,
				})
			} catch (error) {
				console.warn('deleted-account-release-email-failed', error)
			}
			deferAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'signup',
				result: 'failure',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
				reason: 'deleted_account_holds_email',
			})
			return authOperationResult(signupAcceptedBody(normalizedMode))
		}

		if (await isUsernameClaimedInIdentity(env.APP_DB, normalizedUsername)) {
			deferAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'signup',
				result: 'failure',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
				reason: 'username_exists',
			})
			return authOperationResult(
				{ error: 'Username already registered.' },
				{ status: 409 },
			)
		}

		const emailDecision = await assessAccountEmail(normalizedEmail, {
			allowExampleDomain: isNonProductionRuntime(env),
		})
		if (!emailDecision.ok) {
			deferAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'signup',
				result: 'failure',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
				reason: emailDecision.code,
			})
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

		const verificationSend = await inspectVerificationEmailSend({
			db: env.APP_DB,
			email: emailDecision.email,
		})
		if (!verificationSend.ok) {
			deferAuditEvent({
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
			})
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

		const passwordHash = await createPasswordHash(normalizedPassword)

		// Same body and status as a fresh signup so the endpoint does
		// not confirm which addresses hold accounts. Nothing is created
		// or sent.
		const existingUser = await db.findOne(usersTable, {
			where: { email: normalizedEmail },
		})
		if (existingUser && !existingUser.deleted_at) {
			deferAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'signup',
				result: 'failure',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
				reason: 'email_exists',
			})
			return authOperationResult(signupAcceptedBody(normalizedMode))
		}

		const allocated = await allocateSignupIdentity(env.APP_DB, normalizedEmail)
		if (allocated.ok) {
			recordOnboardingFunnelEvent(env, {
				stage: 'signup_started',
				userId: allocated.stableUserId,
			})
		}
		if (!allocated.ok) {
			if (allocated.reason === 'current_email') {
				deferAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'signup',
					result: 'failure',
					email: normalizedEmail,
					ip: requestIp,
					path: url.pathname,
					reason: 'email_exists',
				})
				return authOperationResult(signupAcceptedBody(normalizedMode))
			}
			deferAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'signup',
				result: 'failure',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
				reason: 'former_email_claimed',
			})
			return authOperationResult(
				{
					error: formerEmailClaimedSignupMessage,
					code: formerEmailClaimedSignupCode,
				},
				{ status: 409 },
			)
		}

		let record: {
			id: number
			stableUserId: string
			personalOrgId: string
		} | null = null
		const signupCreatedAt = new Date().toISOString()
		try {
			const stableUserId = allocated.stableUserId
			const personalOrgId = mintPersonalOrgIdForSignup()
			const createdAt = signupCreatedAt
			const createdUser = await db.create(
				usersTable,
				{
					username: normalizedUsername,
					email: normalizedEmail,
					stable_user_id: stableUserId,
					personal_org_id: personalOrgId,
					password_hash: passwordHash,
					...firstTouchAttributionCreateFields(signupAttribution),
					last_active_at: createdAt,
				},
				{
					returnRow: true,
				},
			)
			record = { id: createdUser.id, stableUserId, personalOrgId }
			if (
				typeof body === 'object' &&
				body !== null &&
				(body as Record<string, unknown>).marketingEmailOptIn === true
			) {
				try {
					await setNotificationPreferences(env.APP_DB, {
						userId: stableUserId,
						changes: [{ kind: 'newsletter', channel: 'email', enabled: true }],
						source: 'signup',
						now: new Date(createdAt),
					})
				} catch (error) {
					// The account is usable without the newsletter choice; it stays off.
					console.warn('signup-newsletter-preference-failed', error)
				}
			}
		} catch (error) {
			const uniqueField = getUniqueConstraintField(error)
			if (
				uniqueField === 'email' ||
				uniqueField === 'username' ||
				uniqueField === 'stable_user_id' ||
				uniqueField === 'personal_org_id'
			) {
				const conflict = signupUniqueConflict(uniqueField)
				deferAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'signup',
					result: 'failure',
					email: normalizedEmail,
					ip: requestIp,
					path: url.pathname,
					reason: conflict.reason,
				})
				// A concurrent signup that lost the race on `email` must not
				// leak the address either; only public identifiers get a 409.
				if (uniqueField === 'email') {
					return authOperationResult(signupAcceptedBody(normalizedMode))
				}
				return authOperationResult(
					uniqueField === 'stable_user_id' || uniqueField === 'personal_org_id'
						? {
								error: conflict.error,
								code: formerEmailClaimedSignupCode,
							}
						: { error: conflict.error },
					{ status: 409 },
				)
			}
			throw error
		}
		if (!record) {
			deferAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'signup',
				result: 'failure',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
				reason: 'insert_failed',
			})
			return authOperationResult(
				{ error: 'Unable to create account.' },
				{ status: 500 },
			)
		}

		const signupUser = record
		try {
			await provisionPersonalOrgForSignup(env.APP_DB, {
				stableUserId: signupUser.stableUserId,
				orgId: signupUser.personalOrgId,
				username: normalizedUsername,
				createdAt: signupCreatedAt,
				plan: resolvePlanWrite(null),
				signupWelcomeCreditsPending: 1,
			})
		} catch (error) {
			console.error('Failed to provision personal org at signup:', error)
			invalidatePackageAppOwnerCache({
				stableUserId: signupUser.stableUserId,
			})
			try {
				await rollbackPersonalOrgAfterFailedSignup(
					env.APP_DB,
					signupUser.stableUserId,
					signupUser.personalOrgId,
				)
				await env.APP_DB.prepare(
					`DELETE FROM users WHERE id = ?${andLiveDeletedAtSql()}`,
				)
					.bind(signupUser.id)
					.run()
			} catch (deleteError) {
				console.error(
					'Failed to remove user row after org provision failure:',
					deleteError,
				)
			}
			deferAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'signup',
				result: 'failure',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
				reason: 'org_provision_failed',
			})
			return authOperationResult(
				{ error: 'Unable to create account.' },
				{ status: 500 },
			)
		}

		async function removeFailedSignupUser() {
			invalidatePackageAppOwnerCache({
				stableUserId: signupUser.stableUserId,
			})
			await rollbackPersonalOrgAfterFailedSignup(
				env.APP_DB,
				signupUser.stableUserId,
				signupUser.personalOrgId,
			)
			await env.APP_DB.prepare(
				`DELETE FROM users WHERE id = ?${andLiveDeletedAtSql()}`,
			)
				.bind(signupUser.id)
				.run()
		}

		// INSERT OR IGNORE affects zero rows when the seeded `user` role is
		// missing (partial migration). Fail loudly rather than creating an
		// account with no roles or permissions.
		let assigned = false
		try {
			;({ assigned } = await assignUserRole({
				db: env.APP_DB,
				userId: record.id,
				roleName: 'user',
			}))
		} catch (error) {
			console.error('Failed to assign default role at signup:', error)
		}
		if (!assigned) {
			// Remove the just-created user row so the signup can be retried;
			// otherwise the email/username would be stuck as "already
			// registered" on an account that has no roles.
			try {
				await removeFailedSignupUser()
			} catch (error) {
				console.error(
					'Failed to remove user row after role assignment failure:',
					error,
				)
			}
			deferAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'signup',
				result: 'failure',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
				reason: 'default_role_assignment_failed',
			})
			return authOperationResult(
				{ error: 'Unable to create account.' },
				{ status: 500 },
			)
		}

		try {
			await claimAccountEmail(env.APP_DB, {
				userId: record.id,
				email: normalizedEmail,
			})
		} catch (error) {
			console.error('Failed to claim signup email:', error)
			try {
				await removeFailedSignupUser()
			} catch (deleteError) {
				console.error(
					'Failed to remove user row after email claim failure:',
					deleteError,
				)
			}
			deferAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'signup',
				result: 'failure',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
				reason: 'email_claim_failed',
			})
			return authOperationResult(
				{ error: 'Unable to create account.' },
				{ status: 500 },
			)
		}

		try {
			await createEmailVerification({
				env,
				userId: record.id,
				email: normalizedEmail,
				requestUrl: url,
				redirectTo: signupRedirectTo,
			})
		} catch (error) {
			console.error('Failed to create email verification at signup:', error)
			try {
				await removeFailedSignupUser()
			} catch (deleteError) {
				console.error(
					'Failed to remove user row after verification setup failure:',
					deleteError,
				)
			}
			if (error instanceof VerificationEmailRefusedError) {
				deferAuditEvent({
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
				})
				return authOperationResult(
					{ error: error.message, code: error.code },
					{
						status: error.status,
						headers:
							error.retryAfterSeconds == null
								? undefined
								: { 'Retry-After': String(error.retryAfterSeconds) },
					},
				)
			}
			deferAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'signup',
				result: 'failure',
				email: normalizedEmail,
				ip: requestIp,
				path: url.pathname,
				reason: 'email_verification_setup_failed',
			})
			return authOperationResult(
				{
					error:
						'Unable to send the verification email. Please try signing up again.',
				},
				{ status: 500 },
			)
		}

		// Best-effort: the automatic {username}@<platform domain> inbox is
		// also provisioned on first inbound mail, so a failure here must
		// not fail the signup.
		const platformEmailDomain = getPlatformEmailDomain(env)
		if (platformEmailDomain) {
			try {
				await ensureDefaultEmailInbox({
					db: env.APP_DB,
					userId: record.personalOrgId,
					actorPersonId: record.stableUserId,
					username: normalizedUsername,
					domain: platformEmailDomain,
				})
			} catch (error) {
				console.warn(
					'Failed to provision default email inbox at signup:',
					error,
				)
			}
		}

		// Best-effort: if this email is already in Kit,
		// add signed_up::kody without removing other tags.
		await maybeTagKitSubscriberOnSignup({
			env,
			email: normalizedEmail,
		})
		scheduleKitSubscriberSync({
			env,
			email: normalizedEmail,
			stableUserId: record.stableUserId,
		})
		scheduleUserCreatedEvent({
			env,
			user: {
				id: record.stableUserId,
				username: normalizedUsername,
				email: normalizedEmail,
			},
			source: 'signup',
			attribution: signupAttribution,
		})
		await maybeGrantSignupWelcomeCredits({
			env,
			db: env.APP_DB,
			userId: record.personalOrgId,
		})
		try {
			await attributeReferralAtSignup({
				db: env.APP_DB,
				refereeStableUserId: record.stableUserId,
				refereeUsername: normalizedUsername,
				referralCode: resolveReferralCodeForSignup({
					body: typeof body === 'object' && body !== null ? body : undefined,
					cookieHeader: request.headers.get('Cookie'),
				}),
			})
		} catch (error) {
			console.warn('referral-attribution-failed', error)
		}

		const secure = isSecureRequest(request)
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'auth',
			action: 'signup',
			result: 'success',
			email: normalizedEmail,
			ip: requestIp,
			path: url.pathname,
		})
		recordOnboardingFunnelEvent(env, {
			stage: 'signup_completed',
			userId: record.stableUserId,
		})
		const headers = new Headers()
		let signInRequired = false
		try {
			for (const cookie of await issueSession({
				stableUserId: record.stableUserId,
				email: normalizedEmail,
				rememberMe: false,
			}))
				headers.append('Set-Cookie', cookie)
		} catch (error) {
			if (!(error instanceof BrowserAccountAddError)) throw error
			signInRequired = true
		}
		headers.append(
			'Set-Cookie',
			serializeReferralCookie({ code: null, secure }),
		)
		headers.append(
			'Set-Cookie',
			serializeFirstTouchAttributionCookie({ attribution: null, secure }),
		)
		if (signInRequired) {
			return authOperationResult(
				{
					ok: false as const,
					code: 'account_created_sign_in' as const,
					error: 'Your account was created. Sign in to add it to this browser.',
				},
				{ status: 409, headers },
			)
		}
		return authOperationResult(signupAcceptedBody(normalizedMode), { headers })
	}

	const userRecord = await db.findOne(usersTable, {
		where: { email: normalizedEmail },
	})
	const liveUserRecord = userRecord?.deleted_at ? null : userRecord
	// One derivation for every address, so timing does not tell a deleted
	// account from an unknown one.
	const storedHash =
		userRecord && isUsablePasswordHash(userRecord.password_hash)
			? userRecord.password_hash
			: null
	const passwordMatches =
		(await verifyPassword(
			normalizedPassword,
			storedHash ?? dummyPasswordHash,
		)) && storedHash !== null
	const passwordValid = Boolean(liveUserRecord) && passwordMatches
	if (userRecord?.deleted_at && passwordMatches) {
		// A correct password for a deleted account opens the restore page,
		// never a session. A wrong one reads as any other failed sign-in.
		const restorable = await findRestorableDeletedAccountByEmail(
			env.APP_DB,
			normalizedEmail,
		)
		if (restorable && restorable.id === userRecord.id) {
			if (adding) {
				return authOperationResult(
					{ ok: false, error: deletedAccountAddMessage },
					403,
				)
			}
			const headers = new Headers()
			const recovery = await startAccountRecovery({
				env,
				request,
				account: restorable,
				proof: 'password',
				rememberMe,
			})
			if (!recovery)
				return authOperationResult({ error: browserAccountChangedMessage }, 409)
			for (const cookie of recovery) {
				headers.append('Set-Cookie', cookie)
			}
			return authOperationResult(
				{ ok: true, mode: normalizedMode, accountRestoreRequired: true },
				{ headers },
			)
		}
	}
	if (!liveUserRecord || !passwordValid) {
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'auth',
			action: 'login',
			result: 'failure',
			email: normalizedEmail,
			ip: requestIp,
			path: url.pathname,
			reason: 'invalid_credentials',
		})
		return authOperationResult(
			{ error: 'Invalid email or password.' },
			{ status: 401 },
		)
	}

	try {
		await upgradePasswordHashIfNeeded(
			db,
			liveUserRecord.id,
			normalizedPassword,
			liveUserRecord.password_hash,
		)
	} catch (error) {
		reportHandledError('authenticate-website-password-hash-upgrade', error)
		// A failed hash upgrade must never block an otherwise valid login.
	}

	// Two-factor accounts get a short-lived pending cookie instead of a
	// session; the real session cookie is only issued once the TOTP code
	// passes at POST /verify/2fa.json.
	if (await isTwoFactorEnabled(env.APP_DB, liveUserRecord.id)) {
		setVerifySessionSecret(env.COOKIE_SECRET)
		const secure = isSecureRequest(request)
		const verifyCookie = await createVerifySessionCookie(
			{
				stableUserId: personIdFromStored(liveUserRecord.stable_user_id),
				email: normalizedEmail,
				rememberMe,
				...(adding ? { addAccount: true } : {}),
			},
			secure,
		)
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'auth',
			action: 'login_2fa_challenge',
			result: 'success',
			email: normalizedEmail,
			ip: requestIp,
			path: url.pathname,
		})
		const headers = new Headers()
		headers.append('Set-Cookie', verifyCookie)
		// A pre-existing session must not stay usable while the second
		// factor is still pending for this new login.
		if (!adding) {
			const clear = await clearBrowserSessionForLogin(request, env)
			if (!clear)
				return authOperationResult({ error: browserAccountChangedMessage }, 409)
			for (const cookie of clear) headers.append('Set-Cookie', cookie)
		}
		return authOperationResult(
			{ ok: true, mode: normalizedMode, requiresTwoFactor: true },
			{ headers },
		)
	}

	const stableUserId = personIdFromStored(liveUserRecord.stable_user_id)
	const cookies = await issueSession({
		stableUserId,
		email: normalizedEmail,
		rememberMe,
	})
	await touchLastActiveAt(env.APP_DB, {
		stableUserId,
	})
	await reconcileSignupWelcomeCreditsIfPending({
		env,
		db: env.APP_DB,
		userId: personalOrgIdFromUserRow(liveUserRecord),
	})
	deferAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'auth',
		action: 'login',
		result: 'success',
		email: normalizedEmail,
		ip: requestIp,
		path: url.pathname,
	})
	const headers = new Headers()
	for (const cookie of cookies) headers.append('Set-Cookie', cookie)
	return authOperationResult({ ok: true, mode: normalizedMode }, { headers })
}
