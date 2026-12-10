import { authOperationResult } from './auth-operation-result.ts'
import { getCallbackRedirectUri } from './oauth-provider-redirect.ts'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'
import { isSecureRequest, setAuthSessionSecret } from '#app/auth-session.ts'
import { readLiveAuthSession } from '#app/request-auth-cache.ts'
import {
	clearAddAccountIntent,
	hasAddAccountIntent,
} from '#app/account-switch-cookies.ts'
import {
	browserAccountSwitchingEnabled,
	withBrowserAccountAdd,
} from '#app/browser-account-switch.ts'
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

export async function startWebsiteOAuth(input: {
	env: Env
	request: Request
	url: URL
	body: Record<string, unknown>
	provider: string
	guestClaim?: { code: string; username: string | null } | null
}) {
	if (input.body.addAccount !== true) {
		const result = await beginWebsiteOAuth({ ...input, adding: false })
		if (hasAddAccountIntent(input.request)) {
			result.headers.append(
				'Set-Cookie',
				await clearAddAccountIntent(input.request, input.env.COOKIE_SECRET),
			)
		}
		return result
	}
	return withBrowserAccountAdd(input.request, input.env, true, (adding) =>
		beginWebsiteOAuth({ ...input, adding }),
	)
}

async function beginWebsiteOAuth({
	env,
	request,
	url,
	body,
	provider,
	guestClaim = null,
	adding,
}: {
	env: Env
	request: Request
	url: URL
	body: Record<string, unknown>
	provider: string
	adding: boolean
	/** Server-side claim page starts only; the claim code is the proof. */
	guestClaim?: { code: string; username: string | null } | null
}) {
	const redirectTo = guestClaim
		? `/claim/${encodeURIComponent(guestClaim.code)}`
		: normalizeRedirectTo(url.searchParams.get('redirectTo'))
	setAuthSessionSecret(env.COOKIE_SECRET)
	const session = (await readLiveAuthSession(request, env)).parsed?.session

	if ((!session || adding) && !guestClaim) {
		const protection = await checkPublicFormProtection({
			env,
			request,
			body: typeof body === 'object' && body !== null ? body : {},
		})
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
	const { reauthIndex } = body
	const authorizeUrl = await buildAuthorizeRedirectUrl({
		env,
		provider: providerParam,
		state,
		codeVerifier,
		redirectUri: getCallbackRedirectUri(env, url, providerParam),
	})
	const stateCookie = await createOauthLoginStateCookie(
		{
			provider: providerParam,
			state,
			codeVerifier,
			redirectTo,
			guestClaim,
			...(adding
				? {
						addAccount: true,
						...(typeof reauthIndex === 'number' &&
						Number.isSafeInteger(reauthIndex) &&
						reauthIndex >= 0
							? { reauthIndex }
							: {}),
					}
				: session || (await browserAccountSwitchingEnabled(env, request))
					? { linkPersonId: session?.stableUserId ?? null }
					: {}),
		},
		isSecureRequest(request),
		env.APP_DB,
	)
	return authOperationResult(
		{ ok: true, authorizeUrl },
		{ headers: { 'Set-Cookie': stateCookie } },
	)
}
