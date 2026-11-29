import * as Effect from 'effect/Effect'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import * as Exit from 'effect/Exit'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import {
	base64UrlToBytes,
	bytesToBase64Url,
} from '@kody-internal/shared/base64.ts'
import { orgSectionRestPath } from '#universal/org-section-hrefs.ts'

const consentTokenPurpose = 'kody-mcp-server-authorize-v1'

/**
 * The `authUrl` every MCP server surface returns: a signed-in Kody page that
 * names the server, the authorization server, and the client mode before
 * Continue sends the person to the provider. Null without an org slug, since
 * `/@/-/…` routes nowhere.
 */
export function buildMcpServerAuthorizeUrl(input: {
	appOrigin: string
	orgSlug: string
	serverId: string
}): string | null {
	if (!input.orgSlug.trim()) return null
	return new URL(
		orgSectionRestPath(
			input.orgSlug,
			'mcp-servers',
			`${input.serverId}/authorize`,
		),
		input.appOrigin,
	).toString()
}

type ConsentTokenBinding = {
	personId: string
	orgId: string
	serverId: string
	/** A new authorization attempt mints a new URL, which retires old tokens. */
	authorizationUrl: string
}

const consentSigningKey = Effect.fn(
	'mcp-client.authorize-consent.consentSigningKey',
)(function* (secret: string) {
	if (!secret.trim()) {
		return yield* Effect.fail(
			new Error('Missing COOKIE_SECRET for MCP authorize consent tokens.'),
		)
	}
	return yield* outbound(
		'crypto.subtle.importKey',
		() =>
			crypto.subtle.importKey(
				'raw',
				new TextEncoder().encode(secret),
				{ name: 'HMAC', hash: 'SHA-256' },
				false,
				['sign', 'verify'],
			),
		{ timeout: '5 seconds' },
	)
})

function consentMessage(binding: ConsentTokenBinding) {
	return new TextEncoder().encode(
		JSON.stringify([
			consentTokenPurpose,
			binding.personId,
			binding.orgId,
			binding.serverId,
			binding.authorizationUrl,
		]),
	)
}

/**
 * CSRF token for the consent form. It is bound to the signed-in person, the
 * organization, the server, and the pending authorization, so a token from
 * another session, org, or attempt does not verify.
 */
export const createMcpServerAuthorizeConsentToken = Effect.fn(
	'mcp-client.authorize-consent.createMcpServerAuthorizeConsentToken',
)(function* (input: {
	secret: string
	binding: ConsentTokenBinding
}): Effect.fn.Return<string, unknown> {
	const key = yield* consentSigningKey(input.secret)
	const signature = yield* outbound(
		'crypto.subtle.sign',
		() => crypto.subtle.sign('HMAC', key, consentMessage(input.binding)),
		{ timeout: '5 seconds' },
	)
	return bytesToBase64Url(new Uint8Array(signature))
})

export const verifyMcpServerAuthorizeConsentToken = Effect.fn(
	'mcp-client.authorize-consent.verifyMcpServerAuthorizeConsentToken',
)(function* (input: {
	secret: string
	token: string
	binding: ConsentTokenBinding
}): Effect.fn.Return<boolean, unknown> {
	const signatureExit = yield* Effect.exit(
		Effect.try({
			try: () => new Uint8Array(base64UrlToBytes(input.token)),
			catch: toEffectError,
		}),
	)
	if (Exit.isFailure(signatureExit)) {
		return false
	}
	const key = yield* consentSigningKey(input.secret)
	return yield* outbound(
		'crypto.subtle.verify',
		() =>
			crypto.subtle.verify(
				'HMAC',
				key,
				signatureExit.value,
				consentMessage(input.binding),
			),
		{ timeout: '5 seconds' },
	)
})
