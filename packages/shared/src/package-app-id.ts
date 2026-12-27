/**
 * Ids for the apps one package declares in `kody.app`. A package with the
 * single-object `kody.app` shape has one app with the id `default`.
 */

export const packageAppDefaultId = 'default'

export const packageAppIdMaxLength = 32

/** Same grammar as a package leaf, so `{app}--{leaf}--{handle}` splits cleanly. */
export const packageAppIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * Fields of one app definition. An app id may not be one of these, which is
 * how the single-object shape and the named hash are told apart.
 */
export const packageAppDefinitionFieldNames: ReadonlySet<string> = new Set([
	'type',
	'prewarm',
	'entry',
	'client',
	'assets',
	'cookies',
	'capabilities',
	'files',
	'visitorNeeds',
	'realtime',
	'desktop',
	'runtime',
	'title',
	'description',
])

/** `xn` would make the host label read as a punycode A-label. */
const reservedPackageAppIds: ReadonlySet<string> = new Set(['xn'])

export function getPackageAppIdError(appId: string) {
	if (packageAppDefinitionFieldNames.has(appId)) {
		return `"${appId}" is an app field name and cannot be an app id.`
	}
	if (reservedPackageAppIds.has(appId)) {
		return `"${appId}" is reserved and cannot be an app id.`
	}
	if (
		appId.length > packageAppIdMaxLength ||
		!packageAppIdPattern.test(appId)
	) {
		return `App id "${appId}" must be lowercase letters, numbers, and single hyphens (at most ${packageAppIdMaxLength} characters), for example "admin".`
	}
	return null
}

export function isPackageAppId(value: unknown): value is string {
	return typeof value === 'string' && getPackageAppIdError(value) === null
}

/** `null`, `undefined`, and `''` all mean the package's primary app. */
export function normalizePackageAppId(appId: string | null | undefined) {
	const trimmed = appId?.trim().toLowerCase()
	return trimmed ? trimmed : null
}

/**
 * Storage and row key for one app. The `default` app keeps the bare package
 * key so existing packages keep their rows and buckets.
 */
export function packageAppScopedKey(packageKey: string, appId: string | null) {
	return !appId || appId === packageAppDefaultId
		? packageKey
		: `${packageKey}:app:${appId}`
}
