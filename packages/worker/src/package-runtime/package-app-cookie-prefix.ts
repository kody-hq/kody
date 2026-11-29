import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'

export const packageAppCookiePrefix = Effect.fn(
	'package-app-cookie-prefix.packageAppCookiePrefix',
)(function* (packageId: string) {
	const digest = yield* outbound(
		'crypto.package_app_cookie_prefix_digest',
		() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(packageId)),
		{ timeout: Duration.seconds(30) },
	)
	const hash = [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')
	return `__kapp_${hash.slice(0, 12)}_`
})

export function isPackageAppOwnCookieName(name: string, prefix: string) {
	return (
		name.startsWith(prefix) ||
		name.startsWith(`__Host-${prefix}`) ||
		name.startsWith(`__Secure-${prefix}`)
	)
}

export function filterPackageAppRequestCookies(
	cookieHeader: string | null,
	prefix: string,
): string | null {
	if (!cookieHeader) return null
	const ownCookies = cookieHeader
		.split(';')
		.map((cookie) => cookie.trim())
		.filter((cookie) => {
			const name = cookie.split('=', 1)[0]?.trim() ?? ''
			return isPackageAppOwnCookieName(name, prefix)
		})
	return ownCookies.length > 0 ? ownCookies.join('; ') : null
}
