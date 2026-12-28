import { authOperationResult } from './auth-operation-result.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { object, parseSafe, string } from 'remix/data-schema'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	deferAuditEvent,
} from '#worker/audit-log.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { getUniqueConstraintField } from '#worker/database-errors.ts'
import { createEmailChangeVerification } from '#app/email-change.ts'
import {
	createDeletedAccountReleaseVerification,
	emailClaimReleaseRequestRateLimitConfig,
} from '#app/email-claim-release.ts'
import { findSoftDeletedAccountsHoldingEmail } from './deleted-account-identity-release.ts'
import { isEmailReservedForOtherAccount } from '#worker/identity/email-claims.ts'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import { assessAccountEmail } from '#worker/identity/account-email-policy.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import { checkRateLimit, releaseRateLimit } from '#app/rate-limit.ts'
import { createDb, usersTable } from '#worker/db.ts'
import { verifyPassword } from '@kody-internal/shared/password-hash.ts'

const emailChangeRateLimitConfig = {
	maxRequests: 3,
	windowSeconds: 15 * 60,
}

const emailChangeRequestSchema = object({
	email: string(),
	password: string(),
})

const deletedAccountReleaseRequestSchema = object({ email: string() })

async function findDeletedAccountEligibleForEmailRelease(
	db: D1Database,
	email: string,
) {
	const [holder] = await findSoftDeletedAccountsHoldingEmail(db, email)
	if (!holder || (await isEmailReservedForOtherAccount(db, email, holder.id))) {
		return null
	}
	return holder
}

export async function requestWebsiteEmailChange({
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
	const user = await readAuthenticatedAppUser(request, env)
	if (!user) {
		return authOperationResult({ ok: false, error: 'Unauthorized.' }, 401)
	}

	const parsed = parseSafe(emailChangeRequestSchema, body)
	const requestIp = getRequestIp(request) ?? undefined
	const password = parsed.success ? parsed.value.password : ''
	if (!parsed.success) {
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'email_change_request',
			result: 'failure',
			email: user.email,
			ip: requestIp,
			path: url.pathname,
			reason: 'invalid_payload',
		})
		return authOperationResult(
			{ ok: false, error: 'Invalid request body.' },
			400,
		)
	}
	const requestedEmail = normalizeEmail(parsed.value.email)
	if (requestedEmail === normalizeEmail(user.email)) {
		return authOperationResult(
			{ ok: false, error: 'Enter a different email address.' },
			400,
		)
	}

	const userRecord = await db.findOne(usersTable, {
		where: { id: user.userId },
	})
	if (!userRecord) {
		return authOperationResult({ ok: false, error: 'Unauthorized.' }, 401)
	}

	if (!userRecord.email_verified_at) {
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'email_change_request',
			result: 'failure',
			email: user.email,
			ip: requestIp,
			path: url.pathname,
			reason: 'email_unverified',
		})
		return authOperationResult(
			{
				ok: false,
				error: 'Verify your current email address before changing it.',
			},
			403,
		)
	}

	const rateLimitKey = `email-change:user:${user.userId}`
	const rateLimit = await checkRateLimit(
		env.APP_DB,
		rateLimitKey,
		emailChangeRateLimitConfig,
	)
	if (!rateLimit.allowed) {
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'email_change_request',
			result: 'rate_limited',
			email: user.email,
			ip: requestIp,
			path: url.pathname,
		})
		return authOperationResult(
			{
				ok: false,
				error: 'Too many email change requests. Please try again later.',
			},
			{
				status: 429,
				headers: {
					'Retry-After': String(rateLimit.retryAfterSeconds ?? 60),
				},
			},
		)
	}

	const emailDecision = await assessAccountEmail(requestedEmail, {
		allowExampleDomain: isNonProductionRuntime(env),
	})
	if (!emailDecision.ok) {
		await releaseRateLimit(env.APP_DB, rateLimitKey).catch((error: unknown) =>
			reportHandledError(
				'request-website-email-change-rejected-release-rate-limit',
				error,
			),
		)
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'email_change_request',
			result: 'failure',
			email: user.email,
			ip: requestIp,
			path: url.pathname,
			reason: emailDecision.code,
		})
		return authOperationResult(
			{
				ok: false,
				error: emailDecision.error,
				code: emailDecision.code,
				...(emailDecision.suggestion
					? { suggestion: emailDecision.suggestion }
					: {}),
			},
			400,
		)
	}
	const newEmail = emailDecision.email

	const passwordValid = await verifyPassword(password, userRecord.password_hash)
	if (!passwordValid) {
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'email_change_request',
			result: 'failure',
			email: user.email,
			ip: requestIp,
			path: url.pathname,
			reason: 'invalid_password',
		})
		return authOperationResult(
			{
				ok: false,
				code: 'invalid_password',
				error: 'Password is incorrect.',
			},
			401,
		)
	}

	const existingUser = await db.findOne(usersTable, {
		where: { email: newEmail },
	})
	const reservedByOther = existingUser
		? existingUser.id !== user.userId
		: await isEmailReservedForOtherAccount(env.APP_DB, newEmail, user.userId)
	if (reservedByOther) {
		const canRequestDeletedAccountRelease =
			Boolean(existingUser?.deleted_at) &&
			Boolean(
				await findDeletedAccountEligibleForEmailRelease(env.APP_DB, newEmail),
			)
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'email_change_request',
			result: 'failure',
			email: user.email,
			ip: requestIp,
			path: url.pathname,
			reason: 'email_exists',
		})
		return authOperationResult(
			{
				ok: false,
				error: 'Email already registered.',
				...(canRequestDeletedAccountRelease
					? { canRequestDeletedAccountRelease: true }
					: {}),
			},
			409,
		)
	}

	try {
		await createEmailChangeVerification({
			env,
			userId: user.userId,
			currentEmail: user.email,
			newEmail,
			requestUrl: url,
		})
	} catch (error) {
		await releaseRateLimit(env.APP_DB, rateLimitKey).catch(
			(releaseError: unknown) =>
				reportHandledError(
					'request-website-email-change-failed-release-rate-limit',
					releaseError,
				),
		)
		const uniqueField = getUniqueConstraintField(error)
		if (uniqueField === 'new_email') {
			return authOperationResult(
				{ ok: false, error: 'Email change is already pending.' },
				409,
			)
		}
		console.error('Failed to request email change:', error)
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'email_change_request',
			result: 'failure',
			email: user.email,
			ip: requestIp,
			path: url.pathname,
			reason: 'send_failed',
		})
		return authOperationResult(
			{
				ok: false,
				error:
					'Unable to send the email change verification. Please try again later.',
			},
			502,
		)
	}

	deferAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'account',
		action: 'email_change_request',
		result: 'success',
		email: user.email,
		ip: requestIp,
		path: url.pathname,
		reason: `new_email=${newEmail}`,
	})
	return authOperationResult({
		ok: true,
		formerEmailRemainsClaimed: true,
		message:
			'Verification email sent to your new address. After you confirm, your current address stays tied to this account until you release it from Former addresses.',
	})
}

export async function requestWebsiteDeletedAccountEmailRelease({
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
	const user = await readAuthenticatedAppUser(request, env)
	if (!user) {
		return authOperationResult({ ok: false, error: 'Unauthorized.' }, 401)
	}

	const parsed = parseSafe(deletedAccountReleaseRequestSchema, body)
	const email = parsed.success ? normalizeEmail(parsed.value.email) : ''
	if (!email) {
		return authOperationResult(
			{ ok: false, error: 'Invalid request body.' },
			400,
		)
	}

	const userRecord = await createDb(env.APP_DB).findOne(usersTable, {
		where: { id: user.userId },
	})
	if (!userRecord) {
		return authOperationResult({ ok: false, error: 'Unauthorized.' }, 401)
	}
	if (!userRecord.email_verified_at) {
		return authOperationResult(
			{
				ok: false,
				error: 'Verify your current email address before requesting a release.',
			},
			403,
		)
	}

	const rateLimitKey = `deleted-account-email-release:user:${user.userId}`
	const rateLimit = await checkRateLimit(
		env.APP_DB,
		rateLimitKey,
		emailClaimReleaseRequestRateLimitConfig,
	)
	if (!rateLimit.allowed) {
		return authOperationResult(
			{
				ok: false,
				error: 'Too many release requests. Please try again later.',
			},
			{
				status: 429,
				headers: {
					'Retry-After': String(rateLimit.retryAfterSeconds ?? 60),
				},
			},
		)
	}

	const holder = await findDeletedAccountEligibleForEmailRelease(
		env.APP_DB,
		email,
	)
	if (!holder) {
		return authOperationResult(
			{ ok: false, error: 'No deleted account is holding that email address.' },
			409,
		)
	}

	try {
		await createDeletedAccountReleaseVerification({
			env,
			deletedUserId: holder.id,
			email,
			requestUrl: url,
			forEmailChange: true,
		})
	} catch (error) {
		await releaseRateLimit(env.APP_DB, rateLimitKey).catch(
			(releaseError: unknown) =>
				reportHandledError(
					'request-website-deleted-account-email-release-rate-limit',
					releaseError,
				),
		)
		reportHandledError('request-website-deleted-account-email-release', error)
		return authOperationResult(
			{
				ok: false,
				error: 'Unable to send the release email. Please try again later.',
			},
			502,
		)
	}

	deferAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'account',
		action: 'deleted_account_email_release_request',
		result: 'success',
		email: user.email,
		ip: getRequestIp(request) ?? undefined,
		path: url.pathname,
	})
	return authOperationResult({
		ok: true,
		message:
			'Release email sent. Open the link in that email to free the address, then try changing your email again.',
	})
}
