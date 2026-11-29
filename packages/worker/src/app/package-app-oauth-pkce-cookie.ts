import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import { createCookie } from 'remix/cookie'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import { bytesToBase64Url } from '@kody-internal/shared/base64.ts'
import {
	packageAppOauthPkceCookieName,
	packageAppOauthPkceCookieNameInsecure,
} from '#universal/package-app-oauth-paths.ts'
import type { PackageAppOauthScope } from '#app/package-app-oauth-scopes.ts'

const pkceSecretPurpose = 'kody-package-app-oauth-pkce:v1'
const pkceMaxAgeSeconds = 600

export type PackageAppOauthPkceState = {
	v: 1
	verifier: string
	state: string
	returnTo: string
	orgUsername: string
	kodyId: string
	scopes: Array<PackageAppOauthScope>
	clientId: string
}

const cookies = isolateState(
	(): {
		sourceSecret: string
		secure: ReturnType<typeof createCookie>
		insecure: ReturnType<typeof createCookie>
	} | null => null,
)

const getCookies = Effect.fn('package-app-oauth-pkce-cookie.getCookies')(
	function* (env: Env) {
		const secret = env.COOKIE_SECRET?.trim()
		if (!secret) {
			return yield* Effect.fail(
				new Error('Missing COOKIE_SECRET for package app OAuth PKCE.'),
			)
		}
		if (cookies.current?.sourceSecret === secret) return cookies.current
		const derived = yield* legacy('sha256.sha256Base64Url', () =>
			sha256Base64Url(`${pkceSecretPurpose}:${secret}`),
		)
		const shared = {
			httpOnly: true,
			sameSite: 'Lax' as const,
			path: '/',
			maxAge: pkceMaxAgeSeconds,
			secrets: [derived],
		}
		cookies.current = {
			sourceSecret: secret,
			secure: createCookie(packageAppOauthPkceCookieName, {
				...shared,
				secure: true,
			}),
			insecure: createCookie(packageAppOauthPkceCookieNameInsecure, {
				...shared,
			}),
		}
		return cookies.current
	},
)

export function createPackageAppOauthCodeVerifier() {
	const bytes = new Uint8Array(32)
	crypto.getRandomValues(bytes)
	return bytesToBase64Url(bytes)
}

export function createPackageAppOauthState() {
	const bytes = new Uint8Array(16)
	crypto.getRandomValues(bytes)
	return bytesToBase64Url(bytes)
}

export const createPackageAppOauthPkceCookie = Effect.fn(
	'package-app-oauth-pkce-cookie.createPackageAppOauthPkceCookie',
)(function* (input: {
	env: Env
	secure: boolean
	state: PackageAppOauthPkceState
}) {
	const cookies = yield* getCookies(input.env)
	const cookie = input.secure ? cookies.secure : cookies.insecure
	return yield* outbound(
		'package-app-oauth-pkce-cookie.createPackageAppOauthPkceCookie.serialize',
		() =>
			cookie.serialize(JSON.stringify(input.state), {
				secure: input.secure,
				maxAge: pkceMaxAgeSeconds,
			}),
		{ timeout: '30 seconds' },
	).pipe(Effect.mapError(outboundCause))
})

export const destroyPackageAppOauthPkceCookie = Effect.fn(
	'package-app-oauth-pkce-cookie.destroyPackageAppOauthPkceCookie',
)(function* (input: { env: Env; secure: boolean }) {
	const cookies = yield* getCookies(input.env)
	const cookie = input.secure ? cookies.secure : cookies.insecure
	return yield* outbound(
		'package-app-oauth-pkce-cookie.destroyPackageAppOauthPkceCookie.serialize',
		() =>
			cookie.serialize('', {
				secure: input.secure,
				maxAge: 0,
				expires: new Date(0),
			}),
		{ timeout: '30 seconds' },
	).pipe(Effect.mapError(outboundCause))
})

export const readPackageAppOauthPkceState = Effect.fn(
	'package-app-oauth-pkce-cookie.readPackageAppOauthPkceState',
)(function* (input: {
	request: Request
	env: Env
}): Effect.fn.Return<PackageAppOauthPkceState | null, unknown> {
	const header = input.request.headers.get('Cookie')
	if (!header) return null
	const cookies = yield* getCookies(input.env)
	for (const cookie of [cookies.secure, cookies.insecure]) {
		const raw = yield* outbound(
			'package-app-oauth-pkce-cookie.readPackageAppOauthPkceState.parse',
			() => cookie.parse(header),
			{ timeout: '30 seconds' },
		).pipe(Effect.mapError(outboundCause))
		if (!raw || typeof raw !== 'string') continue
		{
			const outcome1 = yield* Effect.sync(() => {
				const parsed = JSON.parse(raw) as PackageAppOauthPkceState
				if (
					parsed?.v === 1 &&
					typeof parsed.verifier === 'string' &&
					typeof parsed.state === 'string' &&
					typeof parsed.returnTo === 'string' &&
					typeof parsed.orgUsername === 'string' &&
					typeof parsed.kodyId === 'string' &&
					typeof parsed.clientId === 'string' &&
					Array.isArray(parsed.scopes)
				) {
					return ['return', parsed] as const
				}
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
						return ['continue'] as const
					}),
				),
			)
			if (outcome1?.[0] === 'return') return outcome1[1]
			if (outcome1?.[0] === 'continue') continue
		}
	}
	return null
})

export const createS256CodeChallenge = Effect.fn(
	'package-app-oauth-pkce-cookie.createS256CodeChallenge',
)(function* (verifier: string) {
	return yield* legacy('sha256.sha256Base64Url', () =>
		sha256Base64Url(verifier),
	)
})
