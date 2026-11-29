import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { mintIdToken, type OidcGrantProps } from '#worker/oidc/id-token.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { mediaType } from '@kody-internal/shared/media-type.ts'

type TokenEnrichmentHelpers = {
	unwrapToken: <T = OidcGrantProps>(
		token: string,
	) => Promise<{
		scope: Array<string>
		grant: {
			clientId: string
			scope: Array<string>
			props: T
		}
	} | null>
}

function scopeIncludesOpenid(scope: unknown) {
	if (typeof scope === 'string') {
		return scope.split(/\s+/).includes('openid')
	}
	if (Array.isArray(scope)) {
		return scope.includes('openid')
	}
	return false
}

const readTokenGrantType = Effect.fn('token-enrichment.readTokenGrantType')(
	function* (request: Request) {
		const contentType = mediaType(request.headers.get('Content-Type'))
		if (contentType !== 'application/x-www-form-urlencoded') return null
		const formData = yield* outbound(
			'token-enrichment.readTokenGrantType.formData',
			() => request.clone().formData(),
			{ timeout: 5000 },
		)
			.pipe(Effect.mapError(outboundCause))
			.pipe(Effect.catch(() => Effect.sync(() => (() => null)())))
		const grantType = formData?.get('grant_type')
		return typeof grantType === 'string' ? grantType : null
	},
)

export const enrichOAuthTokenResponse = Effect.fn(
	'token-enrichment.enrichOAuthTokenResponse',
)(function* (
	request: Request,
	response: Response,
	env: Env,
	options: { grantType?: string | null } = {},
) {
	if (response.status < 200 || response.status >= 300) return response
	const contentType = mediaType(response.headers.get('Content-Type'))
	if (contentType !== 'application/json') return response

	const body = (yield* outbound(
		'token-enrichment.enrichOAuthTokenResponse.json',
		() => response.clone().json(),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))) as Record<string, unknown>
	const accessToken = body.access_token
	if (typeof accessToken !== 'string' || !accessToken) {
		return response
	}
	if (!scopeIncludesOpenid(body.scope)) {
		return response
	}

	// The provider handles `/oauth/token` internally and never injects
	// `env.OAUTH_PROVIDER` on that path. A later authorize request in the
	// same isolate can leave helpers on `env` (local tests), but a fresh
	// production token request must build them through `resolveOAuthHelpers`.
	const helpers = yield* resolveOAuthHelpers<TokenEnrichmentHelpers>(env)
	if (!helpers) return response
	const tokenSummary = yield* outbound(
		'token-enrichment.enrichOAuthTokenResponse.unwrapToken',
		() => helpers.unwrapToken<OidcGrantProps>(accessToken),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	if (!tokenSummary) return response

	const grantType = options.grantType ?? (yield* readTokenGrantType(request))
	const includeNonce = grantType !== 'refresh_token'
	const idToken = yield* mintIdToken({
		env,
		request,
		clientId: tokenSummary.grant.clientId,
		scope: tokenSummary.scope,
		props: tokenSummary.grant.props,
		includeNonce,
	})

	const enriched = {
		...body,
		id_token: idToken,
	}
	const headers = new Headers(response.headers)
	headers.set('Cache-Control', 'no-store')
	headers.set('Content-Type', 'application/json; charset=utf-8')
	return new Response(JSON.stringify(enriched), {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
})
