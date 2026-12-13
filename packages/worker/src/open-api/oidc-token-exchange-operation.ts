import {
	oidcTokenExchangeInputSchema,
	oidcTokenExchangeOutputSchema,
} from '#worker/ci-oidc/exchange.ts'
import { invalidRequest } from './errors.ts'
import type { NativeApiOperationDefinition } from './native-operation-helpers.ts'

/**
 * RFC 8693 CI OIDC token exchange. HTTP only and pre-auth: the HTTP handler
 * runs it before Bearer authentication because the CI issuer's signed JWT is
 * the credential. Reaching this handler means a caller already authenticated
 * (MCP `api`, a token), which never applies.
 */
export const oidcTokenExchangeDefinition: NativeApiOperationDefinition = {
	summary: 'Exchange a CI OIDC token for a profile token',
	description:
		'RFC 8693 token exchange for CI jobs (trusted publishing). Send a short-lived OIDC JWT from a CI issuer (GitHub Actions `id-token: write`, or a custom issuer the org added) as `subject_token`, with the org slug and the profile id or name. The JWT audience must be `https://kody.codes/@<org>`. Kody verifies the signature against the issuer JWKS, the audience, expiry, single-use `jti`, and a trust rule on the profile, then returns a short-lived `kody_at_` bound to that profile (default 15 minutes, set per rule). No Authorization header. Request a fresh JWT and exchange again when it expires; there is no refresh token. The `kody auth oidc` CLI command and the setup-kody action call this. Off unless the `ci-oidc-exchange` flag is on.',
	inputSchema: oidcTokenExchangeInputSchema,
	outputSchema: oidcTokenExchangeOutputSchema,
	readOnly: false,
	async handler() {
		throw invalidRequest(
			'oidcTokenExchange is HTTP only and takes no Authorization header: POST /v1/oidc/token with the CI OIDC JWT as subject_token. Use `kody auth oidc` in CI.',
		)
	},
}
