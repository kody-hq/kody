import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { signOidcJwt } from '#worker/oidc/keys.ts'
import { oidcSubject } from '#worker/oidc/subject.ts'

export type OidcGrantProps = {
	userId: string
	orgId?: string
	email: string
	username: string
	displayName: string
	authTime: number
	nonce?: string
}

const idTokenLifetimeSeconds = 60 * 60

export const mintIdToken = Effect.fn('id-token.mintIdToken')(function* (input: {
	env: Env
	request: Request
	clientId: string
	scope: Array<string>
	props: OidcGrantProps
	includeNonce: boolean
}) {
	const issuer = getAppBaseUrl({
		env: input.env,
		requestUrl: input.request.url,
	})
	const now = Math.floor((yield* Clock.currentTimeMillis) / 1000)
	const claims: Record<string, unknown> = {
		iss: issuer,
		sub: oidcSubject(input.props),
		aud: input.clientId,
		iat: now,
		exp: now + idTokenLifetimeSeconds,
		auth_time: input.props.authTime,
	}
	if (input.scope.includes('email')) {
		claims.email = input.props.email
		claims.email_verified = true
	}
	if (input.scope.includes('profile')) {
		claims.preferred_username = input.props.username
		claims.name = input.props.displayName
	}
	if (input.includeNonce && input.props.nonce) {
		claims.nonce = input.props.nonce
	}
	return yield* signOidcJwt(input.env, claims)
})
