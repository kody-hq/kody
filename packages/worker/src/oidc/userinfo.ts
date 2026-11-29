import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { jsonResponse } from '#worker/json-response.ts'
import { isAccountEmailVerified } from '#worker/identity/email-verification-state.ts'
import type { OidcGrantProps } from '#worker/oidc/id-token.ts'
import { oidcSubject } from '#worker/oidc/subject.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { mediaType } from '@kody-internal/shared/media-type.ts'

type OidcUserinfoOAuthHelpers = {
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

type OAuthEnv = Env & {
	OAUTH_PROVIDER?: OidcUserinfoOAuthHelpers
}

function readBearerToken(request: Request) {
	const authorization = request.headers.get('Authorization')?.trim()
	if (!authorization?.toLowerCase().startsWith('bearer ')) return null
	const token = authorization.slice('bearer '.length).trim()
	return token || null
}

const readAccessToken = Effect.fn('userinfo.readAccessToken')(function* (
	request: Request,
) {
	const bearer = readBearerToken(request)
	if (bearer) return bearer
	if (request.method !== 'POST') return null
	const contentType = mediaType(request.headers.get('Content-Type'))
	if (contentType !== 'application/x-www-form-urlencoded') return null
	const formData = yield* outbound(
		'userinfo.readAccessToken.formData',
		() => request.formData(),
		{ timeout: 5000 },
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(Effect.catch(() => Effect.sync(() => (() => null)())))
	const accessToken = formData?.get('access_token')
	return typeof accessToken === 'string' && accessToken.trim()
		? accessToken.trim()
		: null
})

export const handleOidcUserinfoRequest = Effect.fn(
	'userinfo.handleOidcUserinfoRequest',
)(function* (request: Request, env: Env) {
	if (
		request.method !== 'GET' &&
		request.method !== 'HEAD' &&
		request.method !== 'POST'
	) {
		return new Response('Method not allowed', { status: 405 })
	}

	const token = yield* readAccessToken(request)
	if (!token) {
		return jsonResponse(
			{
				error: 'invalid_token',
				error_description: 'Missing or invalid bearer token.',
			},
			{ status: 401 },
		)
	}

	// UserInfo is served before `oauthProvider.fetch`, so the library never
	// injects `env.OAUTH_PROVIDER` here. Build the same helpers over OAUTH_KV.
	const helpers = yield* resolveOAuthHelpers<OidcUserinfoOAuthHelpers>(
		env as OAuthEnv,
	)
	if (!helpers) {
		return jsonResponse(
			{
				error: 'invalid_token',
				error_description: 'Access token is invalid or expired.',
			},
			{ status: 401 },
		)
	}
	const tokenSummary = yield* outbound(
		'userinfo.handleOidcUserinfoRequest.unwrapToken',
		() => helpers.unwrapToken<OidcGrantProps>(token),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	if (!tokenSummary) {
		return jsonResponse(
			{
				error: 'invalid_token',
				error_description: 'Access token is invalid or expired.',
			},
			{ status: 401 },
		)
	}

	if (!tokenSummary.scope.includes('openid')) {
		return jsonResponse(
			{
				error: 'insufficient_scope',
				error_description: 'openid scope is required for UserInfo.',
			},
			{ status: 403 },
		)
	}

	const props = tokenSummary.grant.props
	const emailVerified = yield* isAccountEmailVerified({
		db: env.APP_DB,
		email: props.email,
		stableUserId: props.userId,
	})
	if (!emailVerified) {
		return jsonResponse(
			{
				error: 'invalid_token',
				error_description: 'Account email is not verified.',
			},
			{ status: 401 },
		)
	}

	const claims: Record<string, unknown> = {
		sub: oidcSubject(props),
	}
	if (tokenSummary.scope.includes('email')) {
		claims.email = props.email
		claims.email_verified = true
	}
	if (tokenSummary.scope.includes('profile')) {
		claims.preferred_username = props.username
		claims.name = props.displayName
	}

	const headers = {
		'Cache-Control': 'no-store',
		'Content-Type': 'application/json; charset=utf-8',
	}
	if (request.method === 'HEAD') {
		return new Response(null, { status: 200, headers })
	}
	return jsonResponse(claims, { headers })
})
