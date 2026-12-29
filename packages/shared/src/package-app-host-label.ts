/**
 * Grammar for the per-app host label on the package-app domain:
 * `{leaf}--{handle}` for a package's primary app and `{app}--{leaf}--{handle}`
 * for its other apps. Handles never contain `--` (see
 * `dnsSafeUsernamePattern`) and neither leaves nor app ids contain consecutive
 * hyphens, so splitting on `--` is unambiguous.
 */

export const packageAppHostLabelSeparator = '--'

/** DNS label limit (RFC 1035). */
export const packageAppHostLabelMaxLength = 63

/**
 * `xn--{handle}` has the shape of a punycode A-label, which browsers and IDNA
 * libraries decode or reject.
 */
const packageAppHostLabelReservedLeaves: ReadonlySet<string> = new Set(['xn'])

export function isPackageAppHostLabelReservedPackageLeaf(leaf: string) {
	return packageAppHostLabelReservedLeaves.has(leaf.trim().toLowerCase())
}

export function packageAppHostLabelReservedPackageLeafMessage(leaf: string) {
	const normalized = leaf.trim().toLowerCase() || leaf
	return `Cannot create package: ${JSON.stringify(normalized)} is reserved because a package app host starting with "xn--" reads as an internationalized domain name. Choose a different package name leaf.`
}

export function buildPackageAppHostLabel(input: {
	/** Omitted for the package's primary app, which owns the bare label. */
	appId?: string | null
	leaf: string
	handle: string
}) {
	const appId = input.appId?.trim().toLowerCase()
	const base = `${input.leaf.trim().toLowerCase()}${packageAppHostLabelSeparator}${input.handle.trim().toLowerCase()}`
	return appId ? `${appId}${packageAppHostLabelSeparator}${base}` : base
}

/**
 * Null when the label fits in one DNS label; otherwise copy naming both
 * lengths so the owner knows how much to shorten the package or app name.
 */
export function getPackageAppHostLabelLengthError(input: {
	appId?: string | null
	leaf: string
	handle: string
}) {
	const label = buildPackageAppHostLabel(input)
	if (label.length <= packageAppHostLabelMaxLength) return null
	const appId = input.appId?.trim().toLowerCase()
	const maxLeafLength =
		packageAppHostLabelMaxLength -
		packageAppHostLabelSeparator.length -
		input.handle.trim().length -
		(appId ? appId.length + packageAppHostLabelSeparator.length : 0)
	if (appId) {
		return `Package app host "${label}" is ${label.length} characters, over the ${packageAppHostLabelMaxLength} character limit for a hostname label. Shorten the app id "${appId}" or the package name (at most ${Math.max(maxLeafLength, 0)} characters with this app id).`
	}
	return `Package app host "${label}" is ${label.length} characters, over the ${packageAppHostLabelMaxLength} character limit for a hostname label. For @${input.handle.trim().toLowerCase()}, a package with an app needs a name leaf of at most ${maxLeafLength} characters.`
}
