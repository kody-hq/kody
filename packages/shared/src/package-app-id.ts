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

function isAppRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Every app definition in an authored `kody.app` value, for readers of the
 * raw package.json. The single-object shape is one app with the id `default`.
 */
export function listAuthoredPackageAppDefinitions(authored: unknown) {
	if (!isAppRecord(authored)) return []
	const keys = Object.keys(authored)
	const isSingle =
		keys.length === 0 ||
		keys.some((key) => packageAppDefinitionFieldNames.has(key))
	const entries: Array<[string, unknown]> = isSingle
		? [[packageAppDefaultId, authored]]
		: Object.entries(authored)
	return entries.flatMap(([appId, definition]) =>
		isAppRecord(definition) ? [{ appId, definition }] : [],
	)
}

/**
 * Column value for per-app rows (consent, sign-in grants): `''` for the
 * `default` app so rows written before named apps keep applying to it.
 */
export function packageAppStateId(appId: string | null | undefined) {
	const normalized = normalizePackageAppId(appId)
	return !normalized || normalized === packageAppDefaultId ? '' : normalized
}
