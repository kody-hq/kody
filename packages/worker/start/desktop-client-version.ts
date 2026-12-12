/**
 * Desktop releases before 0.1.270 only import a session cookie named
 * `kody_session`, but HTTPS origins now issue `__Host-kody_session`. Those
 * builds can never finish browser sign-in, so the sign-in screen asks them to
 * update instead of failing after the browser round trip.
 */
const minimumBrowserSignInVersion = [0, 1, 270] as const

/**
 * Electron's default user agent carries `<app name>/<version>`. Older builds
 * have no `productName`, so their name is the package name.
 */
export function desktopClientVersion(userAgent: string) {
	const match =
		/(?:^|\s)(?:Kody|@kodycodes\/desktop)\/(\d+)\.(\d+)\.(\d+)\s/.exec(
			userAgent,
		)
	return match ? match.slice(1, 4).map(Number) : null
}

/** Unknown versions are allowed: only a recognized old build is blocked. */
export function desktopNeedsUpdateForSignIn(userAgent: string) {
	const version = desktopClientVersion(userAgent)
	if (!version) return false
	for (const [index, minimum] of minimumBrowserSignInVersion.entries()) {
		const part = version[index]!
		if (part !== minimum) return part < minimum
	}
	return false
}
