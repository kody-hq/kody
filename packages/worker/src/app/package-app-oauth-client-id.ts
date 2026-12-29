import {
	buildPackageAppAuthSlug,
	dnsSafeUsernamePattern,
	isDnsSafeUsername,
	parsePackageAppAuthSlug,
} from '@kody-internal/shared/public-urls.ts'

/**
 * Package-app OAuth client ids are the package identity — no registration.
 * Accepted forms: `@owner/leaf`, `owner/leaf`, optionally URL-encoded. A named
 * app of a package is its own client: `owner/leaf@app`.
 */

const kodyIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export type PackageAppOauthClientId = {
	username: string
	/** The app's auth slug: `leaf`, or `leaf@app` for a named app. */
	kodyId: string
	/** The package leaf, without any app name. */
	packageKodyId: string
	/** Named app; null is the package's `default` app. */
	appId: string | null
	/** Canonical `owner/leaf` or `owner/leaf@app` (no leading @). */
	clientId: string
}

export function parsePackageAppOauthClientId(
	raw: string | null | undefined,
): PackageAppOauthClientId | null {
	if (typeof raw !== 'string') return null
	let trimmed = raw.trim()
	if (!trimmed) return null
	// Query/form parsers usually decode once already; a second decode must not
	// throw (e.g. `%ZZ`) or authorize returns 500 instead of invalid_client.
	try {
		trimmed = decodeURIComponent(trimmed)
	} catch {
		return null
	}
	trimmed = trimmed.trim()
	if (!trimmed) return null
	const withoutAt = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed
	const slash = withoutAt.indexOf('/')
	if (slash <= 0 || slash === withoutAt.length - 1) return null
	const username = withoutAt.slice(0, slash).toLowerCase()
	const kodyIdRaw = withoutAt.slice(slash + 1)
	if (!isDnsSafeUsername(username)) return null
	// Reject nested paths / extra segments.
	if (kodyIdRaw.includes('/')) return null
	const slug = parsePackageAppAuthSlug(kodyIdRaw)
	if (!slug || !kodyIdPattern.test(slug.kodyId)) return null
	if (!dnsSafeUsernamePattern.test(username)) return null
	const kodyId = buildPackageAppAuthSlug(slug)
	return {
		username,
		kodyId,
		packageKodyId: slug.kodyId,
		appId: slug.appId,
		clientId: `${username}/${kodyId}`,
	}
}

export function formatPackageAppOauthClientId(input: {
	username: string
	kodyId: string
}) {
	return `${input.username.trim().toLowerCase()}/${input.kodyId.trim().toLowerCase()}`
}
