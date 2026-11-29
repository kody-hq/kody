import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Sentry from '@sentry/cloudflare'
import { cliCredentialBootstrapNarrowScopes } from '#worker/api-tokens/cli-credential-bootstrap.ts'
import { mintApiToken } from '#worker/api-tokens/service.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { jsonResponse } from '#worker/json-response.ts'
import {
	oauthErrorResponse,
	readFormValue,
} from '#worker/oauth-device/oauth-errors.ts'
import {
	consumeClaimedAgentRegistration,
	findAgentRegistrationByClaimTokenHash,
	hashAgentRegistrationSecret,
	nowSeconds,
	recordAgentClaimPoll,
	restoreClaimedAgentRegistration,
} from './store.ts'

export const agentRegistrationTokenName = 'kody-agent'

/**
 * `POST /oauth/token` with `grant_type=urn:workos:agent-auth:grant-type:claim`
 * (auth.md claim poll). Success is a standard token response whose
 * `access_token` is a user-owned `kody_at_`. There is no refresh token and no
 * identity assertion (ADR 0091): the agent registers again when it expires.
 */
export const handleAgentClaimTokenRequest = Effect.fn(
	'token-grant.handleAgentClaimTokenRequest',
)(function* (input: {
	request: Request
	env: Env
	form: FormData
}): Effect.fn.Return<Response, unknown> {
	const { env, form } = input
	const claimToken = readFormValue(form, 'claim_token')
	if (!claimToken) {
		return oauthErrorResponse('invalid_request', 'claim_token is required.')
	}
	const row = yield* findAgentRegistrationByClaimTokenHash(
		env.APP_DB,
		yield* hashAgentRegistrationSecret(claimToken),
	)
	const now = yield* nowSeconds()
	if (!row || row.expires_at <= now) {
		return oauthErrorResponse(
			'expired_token',
			'This registration is unknown or expired. Register again at /agent/identity.',
		)
	}
	if (row.status === 'consumed') {
		return oauthErrorResponse(
			'invalid_grant',
			'This registration already issued its token. Register again for a new one.',
		)
	}
	if (row.status === 'denied') {
		return oauthErrorResponse(
			'access_denied',
			'The person denied this registration.',
		)
	}
	if (row.status === 'pending') {
		const pace = yield* recordAgentClaimPoll(env.APP_DB, row, now)
		if (pace.tooFast) {
			return oauthErrorResponse(
				'slow_down',
				'Polling too fast. Wait longer between polls.',
				400,
				{ interval: pace.intervalSeconds },
			)
		}
		if (row.attempt_expires_at <= now) {
			return oauthErrorResponse(
				'expired_token',
				'The user code expired. Call /agent/identity/claim with the same claim_token and email for a fresh code.',
			)
		}
		return oauthErrorResponse(
			'authorization_pending',
			'The person has not completed the claim yet.',
		)
	}
	const { user_id: userId, org_id: orgId } = row
	if (!userId || !orgId) {
		return oauthErrorResponse('invalid_grant', 'This claim is incomplete.')
	}
	if (
		!(yield* legacy(
			'token-grant.handleAgentClaimTokenRequest.loadLiveOrgBindingForOrg',
			() => loadLiveOrgBindingForOrg(env.APP_DB, userId, orgId),
		))
	) {
		return oauthErrorResponse(
			'access_denied',
			'The person no longer has access to the selected organization.',
		)
	}
	const consumed = yield* consumeClaimedAgentRegistration(
		env.APP_DB,
		row.id,
		now,
	)
	if (!consumed) {
		return oauthErrorResponse(
			'invalid_grant',
			'This registration already issued its token. Register again for a new one.',
		)
	}
	let minted!: Effect.Success<ReturnType<typeof mintApiToken>>
	const result1 = yield* Effect.gen(function* () {
		minted = yield* mintApiToken({
			db: env.APP_DB,
			userId,
			orgId,
			orgBinding: 'org',
			name: agentRegistrationTokenName,
			scopes: cliCredentialBootstrapNarrowScopes,
			idleTtlSeconds: row.idle_ttl_seconds,
			maxLifetimeSeconds: row.max_lifetime_seconds,
			createdVia: 'agent-registration',
		})
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.gen(function* () {
						const error = Cause.squash(cause2)
						Sentry.captureException(error)
						yield* restoreClaimedAgentRegistration(env.APP_DB, row.id)
						return {
							value: oauthErrorResponse(
								'server_error',
								'Kody could not issue the token. Poll again shortly.',
								500,
							),
						} as const
					}),
		),
	)
	if (result1) return result1.value
	yield* Effect.forkDetach(
		legacy('token-grant.handleAgentClaimTokenRequest.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'oauth',
				action: 'agent_registration_token',
				result: 'success',
				ip: getRequestIp(input.request) ?? undefined,
			}),
		),
		{ startImmediately: true },
	)
	const expiresIn = Math.max(
		0,
		Math.floor(
			(Date.parse(minted.expires_at) - (yield* Clock.currentTimeMillis)) / 1000,
		),
	)
	return jsonResponse(
		{
			access_token: minted.token,
			token_type: 'Bearer',
			expires_in: expiresIn,
			scope: minted.scopes.join(' '),
		},
		{ headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } },
	)
})
