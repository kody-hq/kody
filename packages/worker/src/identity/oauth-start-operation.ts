import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { authOperationResult } from './auth-operation-result.ts'
import { getCallbackRedirectUri } from './oauth-provider-redirect.ts'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'
import { isSecureRequest } from '#app/auth-session.ts'
import { readLiveAuthSession } from '#app/request-auth-cache.ts'
import { checkPublicFormProtection } from '#app/public-form-protection.ts'
import {
	oauthLoginErrorMessages,
	type OauthLoginErrorCode,
} from '#universal/oauth-login-errors.ts'
import {
	isOauthProviderId,
	getOauthClientConfig,
	generateOauthRandomValue,
	buildAuthorizeRedirectUrl,
} from '#app/oauth-providers.ts'
import {
	setOauthLoginStateSecret,
	createOauthLoginStateCookie,
} from '#app/oauth-login-state.ts'

export const startWebsiteOAuth = Effect.fn(
	'oauth-start-operation.startWebsiteOAuth',
)(function* ({
	env,
	request,
	url,
	body,
	provider,
	guestClaim = null,
}: {
	env: Env
	request: Request
	url: URL
	body: Record<string, unknown>
	provider: string
	/** Server-side claim page starts only; the claim code is the proof. */
	guestClaim?: { code: string; username: string | null } | null
}) {
	const redirectTo = guestClaim
		? `/claim/${encodeURIComponent(guestClaim.code)}`
		: normalizeRedirectTo(url.searchParams.get('redirectTo'))
	const session = (yield* legacy(
		'oauth-start-operation.startWebsiteOAuth.readLiveAuthSession',
		() => readLiveAuthSession(request, env),
	)).parsed?.session

	if (!session && !guestClaim) {
		const protection = yield* legacy(
			'oauth-start-operation.startWebsiteOAuth.checkPublicFormProtection',
			() =>
				checkPublicFormProtection({
					env,
					request,
					body: typeof body === 'object' && body !== null ? body : {},
				}),
		)
		if (!protection.ok)
			return authOperationResult({ ok: false, error: protection.error }, 400)
	}

	function startError(code: OauthLoginErrorCode) {
		return authOperationResult(
			{ ok: false, code, error: oauthLoginErrorMessages[code] },
			400,
		)
	}

	const providerParam = provider
	if (!isOauthProviderId(providerParam)) {
		return startError('unknown-provider')
	}
	if (!getOauthClientConfig(env, providerParam)) {
		return startError('not-configured')
	}

	setOauthLoginStateSecret(env.COOKIE_SECRET)
	const state = generateOauthRandomValue()
	const codeVerifier = generateOauthRandomValue()
	const authorizeUrl = yield* legacy(
		'oauth-start-operation.startWebsiteOAuth.buildAuthorizeRedirectUrl',
		() =>
			buildAuthorizeRedirectUrl({
				env,
				provider: providerParam,
				state,
				codeVerifier,
				redirectUri: getCallbackRedirectUri(env, url, providerParam),
			}),
	)
	const stateCookie = yield* legacy(
		'oauth-start-operation.startWebsiteOAuth.createOauthLoginStateCookie',
		() =>
			createOauthLoginStateCookie(
				{
					provider: providerParam,
					state,
					codeVerifier,
					redirectTo,
					guestClaim,
				},
				isSecureRequest(request),
			),
	)
	return authOperationResult(
		{ ok: true, authorizeUrl },
		{ headers: { 'Set-Cookie': stateCookie } },
	)
})
