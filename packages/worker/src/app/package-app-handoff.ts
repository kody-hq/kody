import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import {
	kv,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	base64UrlToBytes,
	bytesToBase64Url,
	utf8ToBase64Url,
} from '@kody-internal/shared/base64.ts'
import { remainingCookieMaxAgeSeconds } from '#app/package-app-session.ts'
import { parsePersonId } from '@kody-internal/shared/owner-person-ids.ts'

/**
 * Cross-site auth handoff for hosted package apps.
 *
 * When package apps are served from their own registrable domain, the app
 * origin's `kody_session` cookie is cross-site and never reaches that host (by
 * design — see docs/contributing/security.md). The app origin therefore mints a
 * short-lived, single-use signed token bound to one user and one package, and
 * the package-app origin exchanges it for its own host-scoped cookie.
 *
 * The token is a bearer credential in a URL, so it is deliberately weak: one
 * minute of validity, bound to the exact package path it was minted for, and
 * burned on first use.
 */

/** Query parameter that carries a freshly minted handoff token. */
export const packageAppHandoffQueryParam = '__kody_handoff'

const handoffTokenTtlMs = 60_000
const handoffSignaturePurpose = 'kody-package-app-handoff:v2'
const handoffReplayKeyPrefix = 'package-app-handoff:'
// Cloudflare KV enforces a 60 second minimum expiration TTL, which matches the
// token lifetime.
const handoffReplayTtlSeconds = 60
// Tokens that omit `sessExp` use a 12 hour package-app cookie lifetime.
const missingSessionExpiryFallbackMs = 60 * 60 * 12 * 1000

export type PackageAppHandoffClaims = {
	stableUserId: string
	username: string
	kodyId: string
}

export type ConsumedPackageAppHandoff = PackageAppHandoffClaims & {
	sessionExpiresAt: number
}

type StoredHandoffPayload = {
	v: 2
	stableUserId: string
	usr: string
	pkg: string
	exp: number
	jti: string
	sessExp?: number
}

function isStoredHandoffPayload(value: unknown): value is StoredHandoffPayload {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	return (
		record.v === 2 &&
		parsePersonId(record.stableUserId) !== null &&
		typeof record.usr === 'string' &&
		record.usr.length > 0 &&
		typeof record.pkg === 'string' &&
		record.pkg.length > 0 &&
		typeof record.exp === 'number' &&
		Number.isFinite(record.exp) &&
		typeof record.jti === 'string' &&
		record.jti.length > 0 &&
		(record.sessExp === undefined ||
			(typeof record.sessExp === 'number' &&
				Number.isFinite(record.sessExp) &&
				record.sessExp > 0))
	)
}

const getHandoffSigningKey = Effect.fn(
	'package-app-handoff.getHandoffSigningKey',
)(function* (env: Env) {
	const secret = env.COOKIE_SECRET?.trim()
	if (!secret) {
		return yield* Effect.fail(
			new Error('Missing COOKIE_SECRET for package app handoff signing.'),
		)
	}
	return yield* outbound(
		'package-app-handoff.getHandoffSigningKey.importKey',
		() =>
			crypto.subtle.importKey(
				'raw',
				new TextEncoder().encode(secret),
				{ name: 'HMAC', hash: 'SHA-256' },
				false,
				['sign', 'verify'],
			),
		{ timeout: '10 seconds' },
	).pipe(Effect.mapError(outboundCause))
})

function signedMessage(payload: string) {
	return new TextEncoder().encode(`${handoffSignaturePurpose}.${payload}`)
}

export const createPackageAppHandoffToken = Effect.fn(
	'package-app-handoff.createPackageAppHandoffToken',
)(function* (input: {
	env: Env
	claims: PackageAppHandoffClaims
	sessionExpiresAt: number
	now?: number
}) {
	const now = input.now ?? (yield* Clock.currentTimeMillis)
	const payload = utf8ToBase64Url(
		JSON.stringify({
			v: 2,
			stableUserId: input.claims.stableUserId,
			usr: input.claims.username,
			pkg: input.claims.kodyId,
			exp: now + handoffTokenTtlMs,
			jti: crypto.randomUUID(),
			sessExp: input.sessionExpiresAt,
		} satisfies StoredHandoffPayload),
	)
	const signature = yield* Effect.gen(function* () {
		const arg1 = yield* getHandoffSigningKey(input.env)
		return yield* outbound(
			'package-app-handoff.createPackageAppHandoffToken.sign',
			() => crypto.subtle.sign('HMAC', arg1, signedMessage(payload)),
			{ timeout: '10 seconds' },
		).pipe(Effect.mapError(outboundCause))
	})
	return `${payload}.${bytesToBase64Url(new Uint8Array(signature))}`
})

/**
 * Validate a handoff token for one package path and burn it so it cannot be
 * replayed.
 *
 * The path binding is checked **before** the burn: a token that does not belong
 * to the requested package was never meant for this request, so consuming it
 * would strand a token the owner can still use (a mistyped URL would otherwise
 * cost them a fresh handoff).
 *
 * Replay protection is best effort: it uses eventually consistent KV, and a
 * missing KV binding only disables the replay check. Signature, expiry, and the
 * path binding always fail closed.
 */
export const consumePackageAppHandoffToken = Effect.fn(
	'package-app-handoff.consumePackageAppHandoffToken',
)(function* (input: {
	env: Env
	token: string
	expected: Pick<PackageAppHandoffClaims, 'username' | 'kodyId'>
	now?: number
}): Effect.fn.Return<ConsumedPackageAppHandoff | null, unknown> {
	const now = input.now ?? (yield* Clock.currentTimeMillis)
	const [payload, signature, ...rest] = input.token.split('.')
	if (!payload || !signature || rest.length > 0) {
		console.warn('Package app handoff rejected.', { reason: 'malformed' })
		return null
	}

	// Missing COOKIE_SECRET must fail loudly (500), not look like an invalid
	// token. Mint and consume run on the runtime Worker in production; if this
	// isolate cannot import the signing key, the visitor otherwise lands on the
	// 403 handoff page with `__kody_handoff` still in the URL.
	const signingKey = yield* getHandoffSigningKey(input.env)
	let signatureValid!: boolean
	{
		const outcome1 = yield* Effect.gen(function* () {
			signatureValid = yield* outbound(
				'package-app-handoff.consumePackageAppHandoffToken.verify',
				() =>
					crypto.subtle.verify(
						'HMAC',
						signingKey,
						base64UrlToBytes(signature),
						signedMessage(payload),
					),
				{ timeout: '10 seconds' },
			).pipe(Effect.mapError(outboundCause))
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
					console.warn('Package app handoff rejected.', { reason: 'signature' })
					return ['return', null] as const
				}),
			),
		)
		if (outcome1) return outcome1[1]
	}
	if (!signatureValid) {
		console.warn('Package app handoff rejected.', { reason: 'signature' })
		return null
	}

	let parsed: unknown
	{
		const outcome2 = yield* Effect.sync(() => {
			parsed = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payload)))
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
					console.warn('Package app handoff rejected.', { reason: 'payload' })
					return ['return', null] as const
				}),
			),
		)
		if (outcome2) return outcome2[1]
	}
	if (!isStoredHandoffPayload(parsed)) {
		console.warn('Package app handoff rejected.', { reason: 'payload' })
		return null
	}
	if (parsed.exp <= now) {
		console.warn('Package app handoff rejected.', { reason: 'expired' })
		return null
	}
	const sessionExpiresAt =
		parsed.sessExp ?? now + missingSessionExpiryFallbackMs
	// Cookie Max-Age is whole seconds. Reject before the burn when the parent
	// session has less than one second left, so a still-usable token is not
	// consumed without a Set-Cookie.
	if ((yield* remainingCookieMaxAgeSeconds(sessionExpiresAt, now)) == null) {
		console.warn('Package app handoff rejected.', { reason: 'expired' })
		return null
	}
	if (
		parsed.usr !== input.expected.username ||
		parsed.pkg !== input.expected.kodyId
	) {
		console.warn('Package app handoff rejected.', { reason: 'path' })
		return null
	}

	const replayStore = input.env.BUNDLE_ARTIFACTS_KV
	if (replayStore) {
		const replayKey = `${handoffReplayKeyPrefix}${parsed.jti}`
		{
			const outcome3 = yield* Effect.gen(function* () {
				if (
					yield* kv(
						'package-app-handoff.consumePackageAppHandoffToken.get',
						() => replayStore.get(replayKey),
					).pipe(Effect.mapError(outboundCause))
				) {
					console.warn('Package app handoff rejected.', { reason: 'replay' })
					return ['return', null] as const
				}
				yield* kv('package-app-handoff.consumePackageAppHandoffToken.put', () =>
					replayStore.put(replayKey, '1', {
						expirationTtl: handoffReplayTtlSeconds,
					}),
				).pipe(Effect.mapError(outboundCause))
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
						const error = Cause.squash(cause)
						console.warn('Package app handoff replay check failed.', error)
					}),
				),
			)
			if (outcome3) return outcome3[1]
		}
	}

	return {
		stableUserId: parsed.stableUserId,
		username: parsed.usr,
		kodyId: parsed.pkg,
		sessionExpiresAt,
	}
})
