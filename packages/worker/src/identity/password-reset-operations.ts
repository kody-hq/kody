// effect-edge: framework callbacks and background work cross the Promise boundary
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { authOperationResult } from './auth-operation-result.ts'
import { object, parseSafe, string } from 'remix/data-schema'
import { createDb, passwordResetsTable, usersTable } from '#worker/db.ts'
import {
	auditDatabaseFromEnv,
	logAuditEvent,
	getRequestIp,
	redactEmailRecipient,
} from '#worker/audit-log.ts'
import { deferWork } from '#worker/deferred-work.ts'
import { createDeletedAccountReleaseVerification } from '#app/email-claim-release.ts'
import {
	sendGatedTransactionalEmail,
	type GatedTransactionalSendResult,
} from '#worker/email/transactional-send-policy.ts'
import {
	registerTransactionalEmailDelivery,
	transactionalPasswordResetConfirmedKind,
	transactionalPasswordResetKind,
} from '#worker/email/verification-delivery.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import {
	createPasswordResetToken,
	hashPasswordResetToken,
	passwordResetTokenExpiryMs,
} from '#worker/identity/password-reset-tokens.ts'
import { applyPasswordChange } from '#app/apply-password-change.ts'
import { clearedFactorsAuditReason } from '#app/clear-account-factors.ts'
import { getPasswordPolicyError } from '@kody-internal/shared/password-policy.ts'
import { checkPublicFormProtection } from '#app/public-form-protection.ts'
import {
	buildPasswordResetConfirmedEmail,
	buildPasswordResetEmail,
} from '#app/email/messages.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import type { OAuthGrantHelpers } from '#worker/oauth-grants.ts'
import {
	personalOrgId,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'

const resetRequestSchema = object({
	email: string(),
})

const resetConfirmSchema = object({
	token: string(),
	password: string(),
})

function logHardBounceSuppression(input: {
	to: string
	kind: string
	result: GatedTransactionalSendResult
}) {
	if (input.result.ok || !('code' in input.result)) return
	if (input.result.code !== 'recipient_hard_bounce') return
	console.info(
		'password-reset-hard-bounce-suppressed',
		JSON.stringify({
			to: redactEmailRecipient(input.to),
			kind: input.kind,
		}),
	)
}

const rememberPasswordResetDelivery = Effect.fn(
	'password-reset-operations.rememberPasswordResetDelivery',
)(function* (input: {
	db: D1Database
	userId: number
	recipient: string
	kind:
		| typeof transactionalPasswordResetKind
		| typeof transactionalPasswordResetConfirmedKind
	result: GatedTransactionalSendResult
}) {
	if (!input.result.ok || !input.result.messageId) return
	const providerMessageId = input.result.messageId
	yield* legacy(
		'password-reset-operations.rememberPasswordResetDelivery.registerTransactionalEmailDelivery',
		() =>
			registerTransactionalEmailDelivery({
				db: input.db,
				providerMessageId,
				userId: input.userId,
				recipient: input.recipient,
				kind: input.kind,
			}),
	).pipe(
		Effect.catch((value) =>
			Effect.sync(() =>
				((error) => {
					console.warn('password-reset-delivery-index-failed', error)
				})(value),
			),
		),
	)
})

function logMissingEmailConfig(payload: { to: string; subject: string }) {
	console.warn(
		'password-reset-email-sender-unconfigured',
		JSON.stringify({
			to: redactEmailRecipient(payload.to),
			subject: payload.subject,
		}),
	)
}

function getPasswordResetEmailConfig(
	env: Pick<Env, 'APP_BASE_URL' | 'SYSTEM_EMAIL_DOMAIN'> & {
		WRANGLER_IS_LOCAL_DEV?: string
	},
	requestUrl?: string | URL,
) {
	return resolveTransactionalEmailConfig({
		env,
		requestUrl: env.WRANGLER_IS_LOCAL_DEV === 'true' ? requestUrl : undefined,
	})
}

export const requestWebsitePasswordReset = Effect.fn(
	'password-reset-operations.requestWebsitePasswordReset',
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
		'password-reset-operations.requestWebsitePasswordReset.checkPublicFormProtection',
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
	const parsed = parseSafe(resetRequestSchema, body)
	const requestIp = getRequestIp(request) ?? undefined
	const normalizedEmail = parsed.success
		? normalizeEmail(parsed.value.email)
		: ''

	if (!parsed.success || !normalizedEmail) {
		yield* Effect.forkDetach(
			legacy(
				'password-reset-operations.requestWebsitePasswordReset.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'password_reset_request',
						result: 'failure',
						email: normalizedEmail || undefined,
						ip: requestIp,
						path: url.pathname,
						reason: 'invalid_payload',
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult({ error: 'Email is required.' }, { status: 400 })
	}

	const userRecord = yield* outbound(
		'password-reset-operations.requestWebsitePasswordReset.findOne',
		() =>
			db.findOne(usersTable, {
				where: { email: normalizedEmail },
			}),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))

	// A soft-deleted account cannot sign in, so a reset link for it would
	// only land the person on a password that login then rejects.
	if (userRecord && !userRecord.deleted_at) {
		const userId = userRecord.id
		// Token writes and the email send happen after the response so
		// the reply latency does not depend on whether the address is
		// registered; the uniform message body alone would still leak
		// account existence through a timing side channel.
		void runEdge(
			legacy(
				'password-reset-operations.requestWebsitePasswordReset.deferWork',
				() =>
					deferWork('password-reset-request-error', () =>
						runEdge(
							Effect.gen(function* () {
								const emailConfig = getPasswordResetEmailConfig(env, url)
								const resetToken = yield* createPasswordResetToken({
									db: env.APP_DB,
									userId,
									expiresAt:
										(yield* Clock.currentTimeMillis) +
										passwordResetTokenExpiryMs,
								})
								const appBaseUrl = new URL(emailConfig?.appBaseUrl ?? url)
									.origin
								const resetUrl = new URL('/reset-password', appBaseUrl)
								resetUrl.searchParams.set('token', resetToken.token)
								const email = buildPasswordResetEmail({
									appBaseUrl,
									resetUrl: resetUrl.toString(),
								})

								if (!emailConfig) {
									logMissingEmailConfig({
										to: normalizedEmail,
										subject: email.subject,
									})
									return
								}

								yield* Effect.gen(function* () {
									const sendResult = yield* legacy(
										'password-reset-operations.requestWebsitePasswordReset.callback.sendGatedTransactionalEmail',
										() =>
											sendGatedTransactionalEmail({
												db: env.APP_DB,
												config: {
													accountId: env.CLOUDFLARE_ACCOUNT_ID,
													apiBaseUrl: env.CLOUDFLARE_API_BASE_URL,
													apiToken: env.CLOUDFLARE_API_TOKEN,
												},
												category: 'essential',
												kind: transactionalPasswordResetKind,
												message: {
													to: normalizedEmail,
													from: emailConfig.fromEmail,
													subject: email.subject,
													html: email.html,
													text: email.text,
												},
											}),
									)
									logHardBounceSuppression({
										to: normalizedEmail,
										kind: transactionalPasswordResetKind,
										result: sendResult,
									})
									yield* rememberPasswordResetDelivery({
										db: env.APP_DB,
										userId,
										recipient: normalizedEmail,
										kind: transactionalPasswordResetKind,
										result: sendResult,
									})
								}).pipe(
									Effect.catchCause((cause2) =>
										Cause.hasInterrupts(cause2)
											? Effect.failCause(cause2)
											: Effect.sync(() => {
													const error = Cause.squash(cause2)
													console.warn('cloudflare-email-error', error)
												}),
									),
								)
							}),
						),
					),
			),
		)

		yield* Effect.forkDetach(
			legacy(
				'password-reset-operations.requestWebsitePasswordReset.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'password_reset_request',
						result: 'success',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
					}),
			),
			{ startImmediately: true },
		)
	} else if (userRecord?.deleted_at) {
		// Mail the release link instead: opening it frees the address and
		// handle so the person can sign up again.
		const deletedUserId = userRecord.id
		void runEdge(
			legacy(
				'password-reset-operations.requestWebsitePasswordReset.deferWork',
				() =>
					deferWork('password-reset-deleted-account-error', () =>
						runEdge(
							Effect.gen(function* () {
								return yield* legacy(
									'password-reset-operations.requestWebsitePasswordReset.callback.createDeletedAccountReleaseVerification',
									() =>
										createDeletedAccountReleaseVerification({
											env,
											deletedUserId,
											email: normalizedEmail,
											requestUrl: url,
										}),
								)
							}),
						),
					),
			),
		)
		yield* Effect.forkDetach(
			legacy(
				'password-reset-operations.requestWebsitePasswordReset.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'password_reset_request',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
						reason: 'account_deleted',
					}),
			),
			{ startImmediately: true },
		)
	} else {
		yield* Effect.forkDetach(
			legacy(
				'password-reset-operations.requestWebsitePasswordReset.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'password_reset_request',
						result: 'failure',
						email: normalizedEmail,
						ip: requestIp,
						path: url.pathname,
						reason: 'email_not_found',
					}),
			),
			{ startImmediately: true },
		)
	}

	return authOperationResult({
		ok: true,
		message: 'If the account exists, a reset email has been sent.',
	})
})

export const confirmWebsitePasswordReset = Effect.fn(
	'password-reset-operations.confirmWebsitePasswordReset',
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
		'password-reset-operations.confirmWebsitePasswordReset.checkPublicFormProtection',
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
	const parsed = parseSafe(resetConfirmSchema, body)
	const requestIp = getRequestIp(request) ?? undefined
	const token = parsed.success ? parsed.value.token.trim() : ''
	const password = parsed.success ? parsed.value.password : ''

	if (!parsed.success || !token || !password) {
		yield* Effect.forkDetach(
			legacy(
				'password-reset-operations.confirmWebsitePasswordReset.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'password_reset_confirm',
						result: 'failure',
						ip: requestIp,
						path: url.pathname,
						reason: 'invalid_payload',
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{ error: 'Token and password are required.' },
			{ status: 400 },
		)
	}

	const passwordError = getPasswordPolicyError(password)
	if (passwordError) {
		yield* Effect.forkDetach(
			legacy(
				'password-reset-operations.confirmWebsitePasswordReset.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'password_reset_confirm',
						result: 'failure',
						ip: requestIp,
						path: url.pathname,
						reason: 'weak_password',
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult({ error: passwordError }, { status: 400 })
	}

	const tokenHash = yield* hashPasswordResetToken(token)
	const resetRecord = yield* outbound(
		'password-reset-operations.confirmWebsitePasswordReset.findOne',
		() =>
			db.findOne(passwordResetsTable, {
				where: { token_hash: tokenHash },
			}),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	const now = yield* Clock.currentTimeMillis

	if (!resetRecord || resetRecord.expires_at < now) {
		if (resetRecord && resetRecord.expires_at < now) {
			yield* outbound(
				'password-reset-operations.confirmWebsitePasswordReset.delete',
				() => db.delete(passwordResetsTable, resetRecord.id),
				{ timeout: 5000 },
			).pipe(Effect.mapError(outboundCause))
		}
		yield* Effect.forkDetach(
			legacy(
				'password-reset-operations.confirmWebsitePasswordReset.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'password_reset_confirm',
						result: 'failure',
						ip: requestIp,
						path: url.pathname,
						reason: resetRecord ? 'expired_token' : 'invalid_token',
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{ error: 'Reset link is invalid or expired.' },
			{ status: 400 },
		)
	}

	const userRecord = yield* outbound(
		'password-reset-operations.confirmWebsitePasswordReset.findOne',
		() =>
			db.findOne(usersTable, {
				where: { id: resetRecord.user_id },
			}),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	if (!userRecord || userRecord.deleted_at) {
		yield* Effect.forkDetach(
			legacy(
				'password-reset-operations.confirmWebsitePasswordReset.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'password_reset_confirm',
						result: 'failure',
						ip: requestIp,
						path: url.pathname,
						reason: 'user_not_found',
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{ error: 'Reset link is invalid or expired.' },
			{ status: 400 },
		)
	}

	const helpers = (env as Env & { OAUTH_PROVIDER?: OAuthGrantHelpers })
		.OAUTH_PROVIDER
	const result = yield* legacy(
		'password-reset-operations.confirmWebsitePasswordReset.applyPasswordChange',
		() =>
			applyPasswordChange({
				db,
				d1: env.APP_DB,
				helpers,
				userId: resetRecord.user_id,
				stableUserId: personalOrgId(
					personIdFromStored(userRecord.stable_user_id),
				),
				password,
				clearSecondFactorsAndConnections: true,
			}),
	)
	if (!result.ok) {
		yield* Effect.forkDetach(
			legacy(
				'password-reset-operations.confirmWebsitePasswordReset.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'password_reset_confirm',
						result: 'failure',
						ip: requestIp,
						path: url.pathname,
						reason:
							result.reason === 'oauth_grant_revoke_failed'
								? result.detail
								: result.reason,
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{ error: 'Unable to finish password reset right now.' },
			{ status: 500 },
		)
	}

	yield* Effect.forkDetach(
		legacy(
			'password-reset-operations.confirmWebsitePasswordReset.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'password_reset_confirm',
					result: 'success',
					ip: requestIp,
					path: url.pathname,
					reason: result.cleared
						? clearedFactorsAuditReason(result.cleared)
						: undefined,
				}),
		),
		{ startImmediately: true },
	)

	const emailConfig = getPasswordResetEmailConfig(env, url)
	const accountUrl = new URL(
		'/account',
		emailConfig?.appBaseUrl ?? url,
	).toString()
	const email = buildPasswordResetConfirmedEmail({
		appBaseUrl: emailConfig?.appBaseUrl ?? new URL(url).origin,
		accountUrl,
	})
	if (!emailConfig) {
		logMissingEmailConfig({
			to: userRecord.email,
			subject: email.subject,
		})
	} else {
		yield* Effect.gen(function* () {
			const sendResult = yield* legacy(
				'password-reset-operations.confirmWebsitePasswordReset.sendGatedTransactionalEmail',
				() =>
					sendGatedTransactionalEmail({
						db: env.APP_DB,
						config: {
							accountId: env.CLOUDFLARE_ACCOUNT_ID,
							apiBaseUrl: env.CLOUDFLARE_API_BASE_URL,
							apiToken: env.CLOUDFLARE_API_TOKEN,
						},
						category: 'essential',
						kind: transactionalPasswordResetConfirmedKind,
						message: {
							to: userRecord.email,
							from: emailConfig.fromEmail,
							subject: email.subject,
							html: email.html,
							text: email.text,
						},
					}),
			)
			logHardBounceSuppression({
				to: userRecord.email,
				kind: transactionalPasswordResetConfirmedKind,
				result: sendResult,
			})
			yield* rememberPasswordResetDelivery({
				db: env.APP_DB,
				userId: resetRecord.user_id,
				recipient: userRecord.email,
				kind: transactionalPasswordResetConfirmedKind,
				result: sendResult,
			})
		}).pipe(
			Effect.catchCause((cause4) =>
				Cause.hasInterrupts(cause4)
					? Effect.failCause(cause4)
					: Effect.sync(() => {
							const error = Cause.squash(cause4)
							console.warn('cloudflare-email-error', error)
						}),
			),
		)
	}

	return authOperationResult({ ok: true })
})
