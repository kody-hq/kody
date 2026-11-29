import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { TipsUnsubscribeResult } from '#universal/token-outcomes.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import {
	optOutTipsEmails,
	verifyTipsUnsubscribeToken,
} from '#worker/usage/tips-unsubscribe.ts'

function getUnsubscribeError(reason: 'missing_token' | 'invalid_token') {
	switch (reason) {
		case 'missing_token':
			return 'Unsubscribe token is required.'
		case 'invalid_token':
			return 'Unsubscribe link is invalid.'
		default: {
			const unreachable: never = reason
			return unreachable
		}
	}
}

export const executeUnsubscribeTips = Effect.fn(
	'unsubscribe-tips.executeUnsubscribeTips',
)(function* ({
	request,
	env,
	token,
}: {
	request: Request
	env: Env
	token: string | null
}): Effect.fn.Return<TipsUnsubscribeResult, unknown> {
	const claims = yield* legacy(
		'unsubscribe-tips.executeUnsubscribeTips.verifyTipsUnsubscribeToken',
		() =>
			verifyTipsUnsubscribeToken({
				env,
				token,
			}),
	)
	const requestIp = getRequestIp(request) ?? undefined

	if (!claims) {
		const reason = token?.trim() ? 'invalid_token' : 'missing_token'
		yield* Effect.forkDetach(
			legacy('unsubscribe-tips.executeUnsubscribeTips.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'tips_unsubscribe',
					result: 'failure',
					ip: requestIp,
					path: '/unsubscribe/tips',
					reason,
				}),
			),
			{ startImmediately: true },
		)
		return {
			title: 'Unsubscribe from tips',
			status: 400 as const,
			ok: false as const,
			error: getUnsubscribeError(reason),
		}
	}

	const result = yield* legacy(
		'unsubscribe-tips.executeUnsubscribeTips.optOutTipsEmails',
		() =>
			optOutTipsEmails({
				db: env.APP_DB,
				userId: claims.userId,
			}),
	)
	yield* Effect.forkDetach(
		legacy('unsubscribe-tips.executeUnsubscribeTips.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'tips_unsubscribe',
				result: result.optedOut ? 'success' : 'failure',
				ip: requestIp,
				path: '/unsubscribe/tips',
				reason: result.alreadyOptedOut
					? 'already_opted_out'
					: result.optedOut
						? 'opted_out'
						: 'user_not_found',
			}),
		),
		{ startImmediately: true },
	)

	if (!result.optedOut) {
		return {
			title: 'Unsubscribe from tips',
			status: 400 as const,
			ok: false as const,
			error: 'Unsubscribe link is invalid.' as const,
		}
	}

	const message = result.alreadyOptedOut
		? 'You were already unsubscribed from Kody tips.'
		: 'You are unsubscribed from Kody tips. Transactional mail such as verification, billing, and error-rate alerts is unchanged.'
	return {
		title: 'Unsubscribed from tips',
		ok: true as const,
		alreadyOptedOut: result.alreadyOptedOut,
		message,
	}
})
