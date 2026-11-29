import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import { utcDayKey } from '@kody-internal/shared/date-keys.ts'
import { isolateMemoByKey } from '#worker/isolate-memo.ts'

/**
 * The per-package bridge capability a package app wrapper holds in its private
 * module scope. It is written into the wrapper module, so it is part of the
 * hashed module graph behind the stable Dynamic Worker id.
 *
 * A cached app build is keyed per owner, package, published commit, and
 * mount. Deriving the capability from that key (and the UTC day) with a
 * server-held key keeps the module text, and so the worker id, stable when
 * the build cache expires and the build is recreated. A random value per
 * build would mint a new worker id (another unique worker day and a cold
 * isolate) on every rebuild.
 *
 * Package code never sees the server key, so it cannot compute the capability
 * for any other build. One build's capability is accepted only by the bridge
 * props of that same build (same package, commit, mount, and day).
 */

const bindingTokenInfo = new TextEncoder().encode(
	'kody-package-app-binding-token-v1',
)

// effect-migration: needs packages/worker/src/isolate-memo.ts:isolateMemoByKey load is typed Promise but PromiseLruCache.getOrCreate now runs create as an Effect (runtime 'Not a valid effect')
const derivationKey: (
	secretStoreKey: string,
) => Effect.Effect<CryptoKey, unknown> = isolateMemoByKey((secretStoreKey) =>
	crypto.subtle
		.importKey('raw', new TextEncoder().encode(secretStoreKey), 'HKDF', false, [
			'deriveKey',
		])
		.then((base) =>
			crypto.subtle.deriveKey(
				{
					name: 'HKDF',
					hash: 'SHA-256',
					salt: new Uint8Array(),
					info: bindingTokenInfo,
				},
				base,
				{ name: 'HMAC', hash: 'SHA-256', length: 256 },
				false,
				['sign'],
			),
		),
)

function toHex(bytes: Uint8Array) {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
		'',
	)
}

/** 32 random bytes as hex: the capability for a one-off (uncached) build. */
export function createRandomPackageBindingToken() {
	const bytes = new Uint8Array(32)
	crypto.getRandomValues(bytes)
	return toHex(bytes)
}

/**
 * The capability for a cached build: HMAC-SHA-256 (HKDF-derived from
 * `SECRET_STORE_KEY`) over the build cache key and the UTC day, as 64 hex
 * chars. Falls back to a random capability when no usable server key is
 * bound (local and unit tests), which is safe but not stable.
 */
export const packageAppBindingTokenFor = Effect.fn(
	'package-app-binding-token.packageAppBindingTokenFor',
)(function* (input: {
	secretStoreKey: string | undefined
	cacheKey: string
	now?: Date
}) {
	const secretStoreKey = input.secretStoreKey?.trim() ?? ''
	if (secretStoreKey.length < 32) {
		return createRandomPackageBindingToken()
	}
	const day = utcDayKey(input.now ?? new Date(yield* Clock.currentTimeMillis))
	const key = yield* derivationKey(secretStoreKey)
	const signature = yield* outbound(
		'crypto.package_app_binding_token_sign',
		() =>
			crypto.subtle.sign(
				'HMAC',
				key,
				new TextEncoder().encode(
					JSON.stringify(['package-app-binding@v1', day, input.cacheKey]),
				),
			),
		{ timeout: Duration.seconds(30) },
	)
	return toHex(new Uint8Array(signature))
})
