/**
 * Package apps share the package-app host, so each app may only set and read
 * cookies whose names start with its `packageContext.cookiePrefix` (or the
 * `__Host-` / `__Secure-` forms of it). The hosted app host and `kody dev`
 * both enforce this with the helpers here.
 */

export const packageAppCookieNameDroppedLabel =
	'package-app-set-cookie-name-dropped'

export function isPackageAppOwnCookieName(name: string, prefix: string) {
	return (
		name.startsWith(prefix) ||
		name.startsWith(`__Host-${prefix}`) ||
		name.startsWith(`__Secure-${prefix}`)
	)
}

/** {@link isPackageAppOwnCookieName} for runtime sources embedded as text. */
export const packageAppOwnCookieNameSource = `function __kodyIsPackageAppOwnCookieName(name, prefix) {
	return name.startsWith(prefix) ||
		name.startsWith('__Host-' + prefix) ||
		name.startsWith('__Secure-' + prefix);
}`
