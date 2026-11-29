import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import { isMcpCallerError } from '#mcp/caller-error.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import {
	createEmailDestinationVerification,
	emailDestinationRateLimitConfig,
	resendEmailDestinationVerification,
} from '#worker/email/destination-verification.ts'
import {
	EmailDestinationError,
	deleteEmailNotificationDestination,
	changeDefaultEmailNotificationDestination,
	type EmailDestinationErrorCode,
} from '#worker/email/destinations.ts'

export { emailDestinationRateLimitConfig }

function destinationVerificationHttpStatus(
	code: EmailDestinationErrorCode,
): number {
	switch (code) {
		case 'rate_limited':
		case 'user_daily_cap':
		case 'recipient_daily_cap':
			return 429
		case 'account_too_new':
			return 403
		case 'not_found':
			return 404
		case 'at_cap':
			return 409
		case 'invalid_email':
		case 'identity_email':
		case 'already_added':
		case 'not_verified':
		case 'cannot_remove_identity':
			return 400
		default: {
			const exhaustive: never = code
			return exhaustive
		}
	}
}

type DestinationContext = {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
}
type DestinationPayload = { ok: true; message: string }
const runDestinationOperation = Effect.fn(
	'account-email-destinations.runDestinationOperation',
)(function* (
	{ request, env, user }: DestinationContext,
	action: 'add' | 'resend' | 'setDefault' | 'remove',
	run: () => Effect.Effect<DestinationPayload, unknown>,
) {
	const requestIp = getRequestIp(request) ?? undefined

	if (!user.emailVerified) {
		yield* Effect.forkDetach(
			legacy(
				'account-email-destinations.runDestinationOperation.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'account',
						action: 'email_destination',
						result: 'failure',
						email: user.email,
						ip: requestIp,
						path: '/account/email',
						reason: 'email_unverified',
					}),
			),
			{ startImmediately: true },
		)
		return operationResult(
			{
				ok: false as const,
				error:
					'Verify your account email before managing destinations.' as const,
			},
			403,
		)
	}

	return yield* Effect.gen(function* () {
		return operationResult(yield* run())
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof EmailDestinationError) {
					const status = destinationVerificationHttpStatus(error.code)
					if (
						error.code === 'rate_limited' ||
						error.code === 'user_daily_cap' ||
						error.code === 'recipient_daily_cap' ||
						error.code === 'account_too_new'
					) {
						yield* Effect.forkDetach(
							legacy(
								'account-email-destinations.runDestinationOperation.logAuditEvent',
								() =>
									logAuditEvent({
										db: auditDatabaseFromEnv(env),
										category: 'account',
										action: 'email_destination',
										result:
											error.code === 'account_too_new'
												? 'failure'
												: 'rate_limited',
										email: user.email,
										ip: requestIp,
										path: '/account/email',
										reason:
											error.code === 'rate_limited'
												? action
												: `${action}:${error.code}`,
									}),
							),
							{ startImmediately: true },
						)
					}
					const headers =
						error.retryAfterSeconds == null
							? undefined
							: { 'Retry-After': String(error.retryAfterSeconds) }
					return operationResult(
						{ ok: false as const, error: error.message },
						headers ? { status, headers } : status,
					)
				}
				if (
					error instanceof Error &&
					(isMcpCallerError(error) ||
						error.message === 'Email destination was not found.' ||
						error.message === 'That address is already verified.')
				) {
					return operationResult(
						{ ok: false as const, error: error.message },
						400,
					)
				}
				console.error('Failed to update email destinations:', error)
				yield* Effect.forkDetach(
					legacy(
						'account-email-destinations.runDestinationOperation.logAuditEvent',
						() =>
							logAuditEvent({
								db: auditDatabaseFromEnv(env),
								category: 'account',
								action: 'email_destination',
								result: 'failure',
								email: user.email,
								ip: requestIp,
								path: '/account/email',
								reason: 'send_failed',
							}),
					),
					{ startImmediately: true },
				)
				return operationResult(
					{
						ok: false as const,
						error:
							'Unable to update email destinations. Please try again later.' as const,
					},
					502,
				)
			}),
		),
	)
})

export const addAccountEmailDestination = Effect.fn(
	'account-email-destinations.addAccountEmailDestination',
)(function* (input: DestinationContext & { email: string }) {
	const { request, env, user } = input
	const email = input.email.trim()
	const requestIp = getRequestIp(request) ?? undefined
	return yield* runDestinationOperation(
		input,
		'add',
		Effect.fnUntraced(function* () {
			const result = yield* legacy(
				'account-email-destinations.addAccountEmailDestination.createEmailDestinationVerification',
				() =>
					createEmailDestinationVerification({
						env,
						userId: user.userId,
						email,
						requestUrl: new URL(request.url),
					}),
			)
			yield* Effect.forkDetach(
				legacy(
					'account-email-destinations.addAccountEmailDestination.logAuditEvent',
					() =>
						logAuditEvent({
							db: auditDatabaseFromEnv(env),
							category: 'account',
							action: 'email_destination',
							result: 'success',
							email: user.email,
							ip: requestIp,
							path: '/account/email',
							reason: `add=${result.destination.email}`,
						}),
				),
				{ startImmediately: true },
			)
			return {
				ok: true as const,
				message: result.created
					? 'Verification email sent. Open the link to start using this address.'
					: 'Verification email sent again. Open the latest link to start using this address.',
			}
		}),
	)
})

export const resendAccountEmailDestination = Effect.fn(
	'account-email-destinations.resendAccountEmailDestination',
)(function* (input: DestinationContext & { destinationId: string }) {
	const { request, env, user } = input
	const destinationId = input.destinationId.trim()
	const requestIp = getRequestIp(request) ?? undefined
	return yield* runDestinationOperation(
		input,
		'resend',
		Effect.fnUntraced(function* () {
			const destination = yield* legacy(
				'account-email-destinations.resendAccountEmailDestination.resendEmailDestinationVerification',
				() =>
					resendEmailDestinationVerification({
						env,
						userId: user.userId,
						destinationId,
						requestUrl: new URL(request.url),
					}),
			)
			yield* Effect.forkDetach(
				legacy(
					'account-email-destinations.resendAccountEmailDestination.logAuditEvent',
					() =>
						logAuditEvent({
							db: auditDatabaseFromEnv(env),
							category: 'account',
							action: 'email_destination',
							result: 'success',
							email: user.email,
							ip: requestIp,
							path: '/account/email',
							reason: `resend=${destination.email}`,
						}),
				),
				{ startImmediately: true },
			)
			return {
				ok: true as const,
				message: 'Verification email sent again.',
			}
		}),
	)
})

export const setDefaultAccountEmailDestination = Effect.fn(
	'account-email-destinations.setDefaultAccountEmailDestination',
)(function* (input: DestinationContext & { destinationId: string }) {
	const { request, env, user } = input
	const destinationId = input.destinationId.trim()
	const requestIp = getRequestIp(request) ?? undefined
	return yield* runDestinationOperation(
		input,
		'setDefault',
		Effect.fnUntraced(function* () {
			yield* legacy(
				'account-email-destinations.setDefaultAccountEmailDestination.changeDefaultEmailNotificationDestination',
				() =>
					changeDefaultEmailNotificationDestination({
						db: env.APP_DB,
						dbUserId: user.userId,
						destinationId,
					}),
			)
			yield* Effect.forkDetach(
				legacy(
					'account-email-destinations.setDefaultAccountEmailDestination.logAuditEvent',
					() =>
						logAuditEvent({
							db: auditDatabaseFromEnv(env),
							category: 'account',
							action: 'email_destination',
							result: 'success',
							email: user.email,
							ip: requestIp,
							path: '/account/email',
							reason: `set_default=${destinationId}`,
						}),
				),
				{ startImmediately: true },
			)
			return {
				ok: true as const,
				message: 'Default email destination updated.',
			}
		}),
	)
})

export const removeAccountEmailDestination = Effect.fn(
	'account-email-destinations.removeAccountEmailDestination',
)(function* (input: DestinationContext & { destinationId: string }) {
	const { request, env, user } = input
	const destinationId = input.destinationId.trim()
	const requestIp = getRequestIp(request) ?? undefined
	return yield* runDestinationOperation(
		input,
		'remove',
		Effect.fnUntraced(function* () {
			yield* legacy(
				'account-email-destinations.removeAccountEmailDestination.deleteEmailNotificationDestination',
				() =>
					deleteEmailNotificationDestination({
						db: env.APP_DB,
						dbUserId: user.userId,
						destinationId,
					}),
			)
			yield* Effect.forkDetach(
				legacy(
					'account-email-destinations.removeAccountEmailDestination.logAuditEvent',
					() =>
						logAuditEvent({
							db: auditDatabaseFromEnv(env),
							category: 'account',
							action: 'email_destination',
							result: 'success',
							email: user.email,
							ip: requestIp,
							path: '/account/email',
							reason: `remove=${destinationId}`,
						}),
				),
				{ startImmediately: true },
			)
			return {
				ok: true as const,
				message: 'Email destination removed.',
			}
		}),
	)
})
