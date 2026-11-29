/**
 * Upstream revocation for an OAuth connection being wiped (ADR 0068
 * amendment 2026-10-29). GitHub OAuth Apps revoke through
 * `DELETE /applications/{client_id}/token`; providers with a known RFC 7009
 * revocation endpoint get a revoke request. Anything else is skipped and
 * reported as `unsupported`. Callers wipe locally whatever this returns; it
 * never throws and never logs a token.
 */

import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'

export type UpstreamRevokeOutcome =
	| 'revoked'
	| 'already_invalid'
	| 'unsupported'
	| 'no_token'
	| 'failed'

export type UpstreamRevokeResult = {
	outcome: UpstreamRevokeOutcome
	/** HTTP status from the provider, when a request was made. */
	status: number | null
}

export type UpstreamRevokeApp = {
	provider: string | null
	tokenUrl: string
	clientId: string
}

const revokeTimeoutMs = 10_000

/** RFC 7009 revocation endpoints for token hosts that publish one. */
const rfc7009RevocationUrls: Record<string, string> = {
	'oauth2.googleapis.com': 'https://oauth2.googleapis.com/revoke',
	'accounts.google.com': 'https://oauth2.googleapis.com/revoke',
}

function tokenHost(tokenUrl: string): string | null {
	if (!URL.canParse(tokenUrl)) return null
	return new URL(tokenUrl).hostname.toLowerCase()
}

export function isGithubOauthApp(app: UpstreamRevokeApp): boolean {
	return (
		app.provider?.toLowerCase() === 'github' ||
		tokenHost(app.tokenUrl) === 'github.com'
	)
}

export function upstreamRevocationSupported(app: UpstreamRevokeApp): boolean {
	if (isGithubOauthApp(app)) return true
	const host = tokenHost(app.tokenUrl)
	return host != null && Object.hasOwn(rfc7009RevocationUrls, host)
}

function basicAuth(clientId: string, clientSecret: string) {
	return `Basic ${btoa(`${clientId}:${clientSecret}`)}`
}

const revokeGithub = Effect.fn('integrations.upstream-revoke.revokeGithub')(
	function* (input: {
		app: UpstreamRevokeApp
		clientSecret: string
		accessToken: string
		fetchImpl: typeof fetch
	}) {
		const response = yield* outbound(
			'integrations.upstream-revoke.github',
			(signal) =>
				input.fetchImpl(
					`https://api.github.com/applications/${encodeURIComponent(input.app.clientId)}/token`,
					{
						method: 'DELETE',
						headers: {
							Accept: 'application/vnd.github+json',
							Authorization: basicAuth(input.app.clientId, input.clientSecret),
							'Content-Type': 'application/json',
							'User-Agent': 'kody',
							'X-GitHub-Api-Version': '2022-11-28',
						},
						body: JSON.stringify({ access_token: input.accessToken }),
						signal,
					},
				),
			{ timeout: Duration.millis(revokeTimeoutMs) },
		)
		yield* outbound(
			'integrations.upstream-revoke.github.cancel',
			() => response.body?.cancel(),
			{ timeout: Duration.millis(revokeTimeoutMs) },
		)
		if (response.status === 204) {
			return { outcome: 'revoked', status: 204 } satisfies UpstreamRevokeResult
		}
		// 404: the token is already gone or does not belong to this app.
		if (response.status === 404) {
			return {
				outcome: 'already_invalid',
				status: 404,
			} satisfies UpstreamRevokeResult
		}
		return {
			outcome: 'failed',
			status: response.status,
		} satisfies UpstreamRevokeResult
	},
)

const revokeRfc7009 = Effect.fn('integrations.upstream-revoke.revokeRfc7009')(
	function* (input: {
		url: string
		app: UpstreamRevokeApp
		clientSecret: string | null
		token: string
		tokenTypeHint: 'access_token' | 'refresh_token'
		fetchImpl: typeof fetch
	}) {
		const body = new URLSearchParams({
			token: input.token,
			token_type_hint: input.tokenTypeHint,
		})
		const headers: Record<string, string> = {
			'Content-Type': 'application/x-www-form-urlencoded',
			Accept: 'application/json',
		}
		if (input.clientSecret) {
			headers.Authorization = basicAuth(input.app.clientId, input.clientSecret)
		} else {
			body.set('client_id', input.app.clientId)
		}
		const response = yield* outbound(
			'integrations.upstream-revoke.rfc7009',
			(signal) =>
				input.fetchImpl(input.url, {
					method: 'POST',
					headers,
					body,
					signal,
				}),
			{ timeout: Duration.millis(revokeTimeoutMs) },
		)
		// RFC 7009 answers 200 for an invalid token; some providers send 400
		// invalid_token instead. Other 400s (invalid_request, ...) left it live.
		if (response.status === 400) {
			const error = yield* outbound(
				'integrations.upstream-revoke.rfc7009.json',
				() => response.json(),
				{ timeout: Duration.millis(revokeTimeoutMs) },
			).pipe(
				Effect.map((parsed) =>
					parsed && typeof parsed === 'object'
						? Reflect.get(parsed, 'error')
						: null,
				),
				Effect.catch(() => Effect.succeed(null)),
			)
			return (
				error === 'invalid_token'
					? { outcome: 'already_invalid', status: 400 }
					: { outcome: 'failed', status: 400 }
			) satisfies UpstreamRevokeResult
		}
		yield* outbound(
			'integrations.upstream-revoke.rfc7009.cancel',
			() => response.body?.cancel(),
			{ timeout: Duration.millis(revokeTimeoutMs) },
		)
		if (response.ok) {
			return {
				outcome: 'revoked',
				status: response.status,
			} satisfies UpstreamRevokeResult
		}
		return {
			outcome: 'failed',
			status: response.status,
		} satisfies UpstreamRevokeResult
	},
)

export const revokeOauthTokensUpstream = Effect.fn(
	'integrations.upstream-revoke.revokeOauthTokensUpstream',
)(function* (input: {
	app: UpstreamRevokeApp
	clientSecret: string | null
	accessToken: string | null
	refreshToken: string | null
	fetchImpl?: typeof fetch
}): Effect.fn.Return<UpstreamRevokeResult> {
	const fetchImpl = input.fetchImpl ?? fetch
	return yield* Effect.gen(function* () {
		if (isGithubOauthApp(input.app)) {
			if (!input.accessToken) {
				return {
					outcome: 'no_token',
					status: null,
				} satisfies UpstreamRevokeResult
			}
			if (!input.clientSecret) {
				return {
					outcome: 'unsupported',
					status: null,
				} satisfies UpstreamRevokeResult
			}
			return yield* revokeGithub({
				app: input.app,
				clientSecret: input.clientSecret,
				accessToken: input.accessToken,
				fetchImpl,
			})
		}
		const host = tokenHost(input.app.tokenUrl)
		const url =
			host && Object.hasOwn(rfc7009RevocationUrls, host)
				? rfc7009RevocationUrls[host]
				: undefined
		if (!url) {
			return {
				outcome: 'unsupported',
				status: null,
			} satisfies UpstreamRevokeResult
		}
		// Revoking the refresh token ends the whole grant where supported.
		const token = input.refreshToken ?? input.accessToken
		if (!token) {
			return {
				outcome: 'no_token',
				status: null,
			} satisfies UpstreamRevokeResult
		}
		return yield* revokeRfc7009({
			url,
			app: input.app,
			clientSecret: input.clientSecret,
			token,
			tokenTypeHint: input.refreshToken ? 'refresh_token' : 'access_token',
			fetchImpl,
		})
	}).pipe(
		Effect.catch(() =>
			Effect.succeed({
				outcome: 'failed',
				status: null,
			} satisfies UpstreamRevokeResult),
		),
	)
})
