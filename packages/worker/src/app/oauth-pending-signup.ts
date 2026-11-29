import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	base64UrlToBytes,
	bytesToBase64Url,
} from '@kody-internal/shared/base64.ts'
import { createCookie } from 'remix/cookie'
import {
	isOauthProviderId,
	type OauthProviderId,
} from '#app/oauth-providers.ts'
import { isolateMemoByKey } from '#worker/isolate-memo.ts'

/**
 * Short-lived signed cookie that parks a verified social identity while the
 * person chooses a permanent username. Account creation waits until they
 * submit; the cookie alone never grants a session.
 *
 * Cleared on successful signup, expiry, or when the person abandons the flow.
 * `csrf` is echoed in the choose-username form so the POST must match this
 * cookie (single-use consume clears it).
 *
 * Provider bearer tokens (Discord `guilds.join`) are AES-GCM encrypted with
 * COOKIE_SECRET before the JSON is signed — Remix cookies are signed, not
 * sealed, so a plaintext token would be readable on every same-origin request.
 */
const oauthPendingSignupMaxAgeSeconds = 60 * 10
const accessTokenPurpose = 'oauth-pending-access-token'
const ciphertextVersion = 'v1'
const ivBytes = 12

export type OauthPendingSignup = {
	provider: OauthProviderId
	providerUserId: string
	email: string
	providerUsername: string | null
	displayName: string | null
	suggestedUsername: string
	redirectTo: string | null
	csrf: string
	/** Ephemeral Discord guild.join token; discarded after signup. */
	accessToken: string | null
	issuedAt: number
}

type StoredOauthPendingSignup = {
	v: 1
	provider: OauthProviderId
	providerUserId: string
	email: string
	providerUsername: string | null
	displayName: string | null
	suggestedUsername: string
	redirectTo: string | null
	csrf: string
	/** AES-GCM ciphertext (`v1.<iv>.<ct>`) or null when no token was parked. */
	accessTokenEnc: string | null
	issuedAt: number
}

let pendingCookie: ReturnType<typeof createCookie> | null = null
let pendingSecret: string | null = null

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()
const derivedEncryptionKeys = isolateMemoByKey((cacheKey) =>
	crypto.subtle
		.digest('SHA-256', textEncoder.encode(cacheKey))
		.then((digest) =>
			crypto.subtle.importKey('raw', digest, 'AES-GCM', false, [
				'encrypt',
				'decrypt',
			]),
		),
)

export function setOauthPendingSignupSecret(secret: string) {
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for OAuth pending signup signing.')
	}

	if (pendingCookie && pendingSecret === secret) {
		return
	}

	pendingSecret = secret
	derivedEncryptionKeys.clear()
	pendingCookie = createCookie('kody_oauth_pending', {
		httpOnly: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: oauthPendingSignupMaxAgeSeconds,
		secrets: [secret],
	})
}

function getPendingCookie() {
	if (!pendingCookie) {
		throw new Error(
			'OAuth pending signup cookie not configured. Call setOauthPendingSignupSecret.',
		)
	}

	return pendingCookie
}

function requirePendingSecret() {
	if (!pendingSecret) {
		throw new Error(
			'OAuth pending signup cookie not configured. Call setOauthPendingSignupSecret.',
		)
	}
	return pendingSecret
}

function accessTokenContext(provider: OauthProviderId, providerUserId: string) {
	return `${provider}:${providerUserId}`
}

function buildAad(context: string) {
	return textEncoder.encode(
		`kody.${ciphertextVersion}|${accessTokenPurpose}|${context}`,
	)
}

const deriveEncryptionKey = Effect.fn(
	'oauth-pending-signup.deriveEncryptionKey',
)(function* (secret: string) {
	return yield* legacy('oauth-pending-signup.derivedEncryptionKeys', () =>
		derivedEncryptionKeys(`${accessTokenPurpose}:${secret}`),
	)
})

const encryptAccessToken = Effect.fn('oauth-pending-signup.encryptAccessToken')(
	function* (token: string, context: string) {
		const key = yield* deriveEncryptionKey(requirePendingSecret())
		const iv = crypto.getRandomValues(new Uint8Array(ivBytes))
		const ciphertext = yield* outbound(
			'oauth-pending-signup.encryptAccessToken.encrypt',
			() =>
				crypto.subtle.encrypt(
					{
						name: 'AES-GCM',
						iv,
						additionalData: buildAad(context),
					},
					key,
					textEncoder.encode(token),
				),
			{ timeout: '10 seconds' },
		).pipe(Effect.mapError(outboundCause))
		return `${ciphertextVersion}.${bytesToBase64Url(iv)}.${bytesToBase64Url(
			new Uint8Array(ciphertext),
		)}`
	},
)

const decryptAccessToken = Effect.fn('oauth-pending-signup.decryptAccessToken')(
	function* (payload: string, context: string) {
		const parts = payload.split('.')
		if (parts.length !== 3) {
			return yield* Effect.fail(
				new Error('Invalid encrypted pending OAuth access token.'),
			)
		}
		const [version, ivPart, ciphertextPart] = parts
		if (version !== ciphertextVersion || !ivPart || !ciphertextPart) {
			return yield* Effect.fail(
				new Error('Invalid encrypted pending OAuth access token.'),
			)
		}
		const key = yield* deriveEncryptionKey(requirePendingSecret())
		const plaintext = yield* outbound(
			'oauth-pending-signup.decryptAccessToken.decrypt',
			() =>
				crypto.subtle.decrypt(
					{
						name: 'AES-GCM',
						iv: base64UrlToBytes(ivPart),
						additionalData: buildAad(context),
					},
					key,
					base64UrlToBytes(ciphertextPart),
				),
			{ timeout: '10 seconds' },
		).pipe(Effect.mapError(outboundCause))
		return textDecoder.decode(plaintext)
	},
)

function isStoredOauthPendingSignup(
	value: unknown,
): value is StoredOauthPendingSignup {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		record.v === 1 &&
		typeof record.provider === 'string' &&
		isOauthProviderId(record.provider) &&
		typeof record.providerUserId === 'string' &&
		record.providerUserId.length > 0 &&
		typeof record.email === 'string' &&
		record.email.length > 0 &&
		(record.providerUsername === null ||
			typeof record.providerUsername === 'string') &&
		(record.displayName === null || typeof record.displayName === 'string') &&
		typeof record.suggestedUsername === 'string' &&
		record.suggestedUsername.length > 0 &&
		(record.redirectTo === null || typeof record.redirectTo === 'string') &&
		typeof record.csrf === 'string' &&
		record.csrf.length > 0 &&
		(record.accessTokenEnc === null ||
			typeof record.accessTokenEnc === 'string') &&
		typeof record.issuedAt === 'number' &&
		Number.isFinite(record.issuedAt)
	)
}

const normalizePending = Effect.fn('oauth-pending-signup.normalizePending')(
	function* (
		value: StoredOauthPendingSignup,
	): Effect.fn.Return<OauthPendingSignup | null, unknown> {
		let accessToken: string | null = null
		if (value.accessTokenEnc) {
			{
				const outcome1 = yield* Effect.gen(function* () {
					accessToken = yield* decryptAccessToken(
						value.accessTokenEnc!,
						accessTokenContext(value.provider, value.providerUserId),
					)
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
							return ['return', null] as const
						}),
					),
				)
				if (outcome1) return outcome1[1]
			}
		}
		return {
			provider: value.provider,
			providerUserId: value.providerUserId,
			email: value.email,
			providerUsername: value.providerUsername,
			displayName: value.displayName,
			suggestedUsername: value.suggestedUsername,
			redirectTo: value.redirectTo,
			csrf: value.csrf,
			accessToken,
			issuedAt: value.issuedAt,
		}
	},
)

export const createOauthPendingSignupCookie = Effect.fn(
	'oauth-pending-signup.createOauthPendingSignupCookie',
)(function* (state: OauthPendingSignup, secure: boolean) {
	const accessTokenEnc = state.accessToken
		? yield* encryptAccessToken(
				state.accessToken,
				accessTokenContext(state.provider, state.providerUserId),
			)
		: null
	const stored: StoredOauthPendingSignup = {
		v: 1,
		provider: state.provider,
		providerUserId: state.providerUserId,
		email: state.email,
		providerUsername: state.providerUsername,
		displayName: state.displayName,
		suggestedUsername: state.suggestedUsername,
		redirectTo: state.redirectTo,
		csrf: state.csrf,
		accessTokenEnc,
		issuedAt: state.issuedAt,
	}
	return yield* outbound(
		'oauth-pending-signup.createOauthPendingSignupCookie.serialize',
		() => getPendingCookie().serialize(JSON.stringify(stored), { secure }),
		{ timeout: '10 seconds' },
	).pipe(Effect.mapError(outboundCause))
})

export const destroyOauthPendingSignupCookie = Effect.fn(
	'oauth-pending-signup.destroyOauthPendingSignupCookie',
)(function* (secure: boolean) {
	return yield* outbound(
		'oauth-pending-signup.destroyOauthPendingSignupCookie.serialize',
		() =>
			getPendingCookie().serialize('', {
				secure,
				maxAge: 0,
				expires: new Date(0),
			}),
		{ timeout: '10 seconds' },
	).pipe(Effect.mapError(outboundCause))
})

export const readOauthPendingSignup = Effect.fn(
	'oauth-pending-signup.readOauthPendingSignup',
)(function* (
	request: Request,
): Effect.fn.Return<OauthPendingSignup | null, unknown> {
	const cookieHeader = request.headers.get('Cookie')
	if (!cookieHeader) return null

	const stored = yield* outbound(
		'oauth-pending-signup.readOauthPendingSignup.parse',
		() => getPendingCookie().parse(cookieHeader),
		{ timeout: '10 seconds' },
	).pipe(Effect.mapError(outboundCause))
	if (!stored || typeof stored !== 'string') return null

	return yield* Effect.gen(function* () {
		const parsed = JSON.parse(stored)
		if (!isStoredOauthPendingSignup(parsed)) return null
		const pending = yield* normalizePending(parsed)
		if (!pending) return null
		const ageMs = (yield* Clock.currentTimeMillis) - pending.issuedAt
		if (ageMs < 0 || ageMs > oauthPendingSignupMaxAgeSeconds * 1000) {
			return null
		}
		return pending
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				return null
			}),
		),
	)
})

export const oauthPendingSignupMaxAgeMs = oauthPendingSignupMaxAgeSeconds * 1000
