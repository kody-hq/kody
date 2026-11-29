import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Sentry from '@sentry/cloudflare'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { deviceGrantUnauthorizedClientMessage } from './authorization-endpoint.ts'
import { mintDeviceGrantTokens } from './consume-grant.ts'
import { hashDeviceCode, isDeviceGrantClientAllowed } from './device-grant.ts'
import { oauthErrorResponse, readFormValue } from './oauth-errors.ts'
import {
	consumeApprovedDeviceAuthorization,
	findDeviceAuthorizationByDeviceCodeHash,
	nowSeconds,
	recordDevicePoll,
} from './store.ts'

/**
 * `POST /oauth/token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code`
 * (RFC 8628 section 3.4). Returns either an RFC 8628 error response or the
 * internal authorization_code request the caller must send through the
 * provider so the success path is the provider's own token response.
 */
export const handleDeviceCodeTokenRequest = Effect.fn(
	'token-grant.handleDeviceCodeTokenRequest',
)(function* (input: {
	request: Request
	env: Env
	form: FormData
	fetchProvider: (request: Request) => Promise<Response>
}): Effect.fn.Return<
	{ response: Response } | { providerRequest: Request },
	unknown
> {
	const { env, form } = input
	const appOrigin = getAppBaseUrl({ env, requestUrl: input.request.url })
	const clientId = readFormValue(form, 'client_id')
	const deviceCode = readFormValue(form, 'device_code')
	const ip = getRequestIp(input.request) ?? undefined
	if (!clientId || !deviceCode) {
		return {
			response: oauthErrorResponse(
				'invalid_request',
				'client_id and device_code are required.',
			),
		}
	}
	if (!isDeviceGrantClientAllowed(appOrigin, clientId)) {
		return {
			response: oauthErrorResponse(
				'unauthorized_client',
				deviceGrantUnauthorizedClientMessage,
			),
		}
	}
	const row = yield* findDeviceAuthorizationByDeviceCodeHash(
		env.APP_DB,
		yield* hashDeviceCode(deviceCode),
	)
	if (!row || row.client_id !== clientId || row.kind !== 'cli') {
		return {
			response: oauthErrorResponse(
				'invalid_grant',
				'Unknown device_code for this client.',
			),
		}
	}
	if (row.status === 'consumed') {
		yield* Effect.forkDetach(
			legacy('token-grant.handleDeviceCodeTokenRequest.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'device_token',
					result: 'failure',
					ip,
					clientId,
					reason: 'device_code_reused',
				}),
			),
			{ startImmediately: true },
		)
		return {
			response: oauthErrorResponse(
				'invalid_grant',
				'This device_code was already used. Start a new sign-in.',
			),
		}
	}
	const now = yield* nowSeconds()
	if (row.expires_at <= now) {
		return {
			response: oauthErrorResponse(
				'expired_token',
				'The sign-in code expired. Start a new sign-in.',
			),
		}
	}
	const poll = yield* recordDevicePoll(env.APP_DB, row, now)
	if (poll.tooFast) {
		return {
			response: oauthErrorResponse(
				'slow_down',
				`Polling too fast. Wait at least ${poll.intervalSeconds} seconds between requests.`,
				400,
				{ interval: poll.intervalSeconds },
			),
		}
	}
	if (row.status === 'denied') {
		return {
			response: oauthErrorResponse('access_denied', 'The sign-in was denied.'),
		}
	}
	if (row.status === 'pending') {
		return {
			response: oauthErrorResponse(
				'authorization_pending',
				'Waiting for the sign-in to be approved.',
			),
		}
	}
	if (!(yield* consumeApprovedDeviceAuthorization(env.APP_DB, row.id, now))) {
		return {
			response: oauthErrorResponse(
				'invalid_grant',
				'This device_code was already used. Start a new sign-in.',
			),
		}
	}
	const result1 = yield* Effect.gen(function* () {
		return {
			value: {
				providerRequest: yield* mintDeviceGrantTokens({
					request: input.request,
					env,
					row,
					fetchProvider: input.fetchProvider,
				}),
			},
		} as const
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.sync(() => {
						const error = Cause.squash(cause2)
						Sentry.captureException(error)
						return {
							value: {
								response: oauthErrorResponse(
									'invalid_grant',
									'The approved sign-in could not be completed. Start a new sign-in.',
								),
							},
						} as const
					}),
		),
	)
	return result1.value
})
