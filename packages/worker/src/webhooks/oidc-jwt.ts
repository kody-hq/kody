import type { PackageWebhookOidcJwtVerificationEntry } from '#worker/package-registry/manifest.ts'
import {
	checkJwtTimes,
	externalOidcMaxJwksBytes,
	externalOidcMaxTokenBytes,
	externalOidcMinJwksTtlMs,
	jwtAudiences,
	parseJwt,
	verifyJwtSignature,
} from '#worker/oidc-external/jwt.ts'

/**
 * Inbound webhook OIDC JWT verification (`verification.type: 'oidc-jwt'`).
 * Checks bearer tokens other issuers sign for deliveries to a minted webhook
 * URL; the shared JWT and JWKS checks live in `#worker/oidc-external/jwt.ts`.
 */

export const webhookOidcMaxJwksBytes = externalOidcMaxJwksBytes
/** Floor on JWKS cache lifetime, and the cooldown between unknown-kid refreshes. */
export const webhookOidcMinJwksTtlMs = externalOidcMinJwksTtlMs

type WebhookOidcJwtFailure =
	| 'oidc_missing_token'
	| 'oidc_malformed_token'
	| 'oidc_unsupported_alg'
	| 'oidc_jwks_unavailable'
	| 'oidc_unknown_kid'
	| 'oidc_invalid_signature'
	| 'oidc_wrong_issuer'
	| 'oidc_wrong_audience'
	| 'oidc_expired'
	| 'oidc_not_yet_valid'
	| 'oidc_sub_mismatch'
	| 'oidc_email_mismatch'
	| 'oidc_email_unverified'

export type WebhookOidcJwtResult =
	| { ok: true; claims: Record<string, unknown> }
	| { ok: false; error: WebhookOidcJwtFailure }

/**
 * Verify the `Authorization: Bearer` JWT on a webhook delivery against the
 * declared issuer, JWKS, audience, and any subject and email pins. Fails
 * closed: any missing, malformed, or unverifiable token is a failure.
 */
export async function verifyWebhookOidcJwt(input: {
	authorization: string | null
	verification: PackageWebhookOidcJwtVerificationEntry
	nowMs: number
}): Promise<WebhookOidcJwtResult> {
	const token = readBearerToken(input.authorization)
	if (!token) return { ok: false, error: 'oidc_missing_token' }
	const parsed = parseJwt(token)
	if (!parsed) return { ok: false, error: 'oidc_malformed_token' }
	const signature = await verifyJwtSignature({
		jwt: parsed,
		jwksUrl: input.verification.jwksUrl,
		nowMs: input.nowMs,
		logPrefix: 'webhook-oidc-jwt',
	})
	if (!signature.ok) return signature
	const { claims } = parsed
	if (claims.iss !== input.verification.issuer) {
		return { ok: false, error: 'oidc_wrong_issuer' }
	}
	if (!jwtAudiences(claims).includes(input.verification.audience)) {
		return { ok: false, error: 'oidc_wrong_audience' }
	}
	const timeFailure = checkJwtTimes(claims, input.nowMs)
	if (timeFailure) return { ok: false, error: timeFailure }
	const expectedSub = input.verification.sub
	if (expectedSub !== undefined && claims.sub !== expectedSub) {
		return { ok: false, error: 'oidc_sub_mismatch' }
	}
	const expectedEmail = input.verification.email
	if (expectedEmail !== undefined) {
		if (
			typeof claims.email !== 'string' ||
			claims.email.toLowerCase() !== expectedEmail.toLowerCase()
		) {
			return { ok: false, error: 'oidc_email_mismatch' }
		}
		if (claims.email_verified !== undefined && claims.email_verified !== true) {
			return { ok: false, error: 'oidc_email_unverified' }
		}
	}
	return { ok: true, claims }
}

function readBearerToken(authorization: string | null) {
	const match = /^Bearer[ ]+([^\s]+)[ ]*$/i.exec(authorization ?? '')
	const token = match?.[1]
	if (!token || token.length > externalOidcMaxTokenBytes) return null
	return token
}
