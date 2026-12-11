/**
 * Grammar for the per-app host label `{leaf}--{handle}` on the package-app
 * domain. Handles never contain `--` (see `dnsSafeUsernamePattern`) and leaves
 * never contain consecutive hyphens, so the first `--` splits the label
 * unambiguously.
 */

export const packageAppHostLabelSeparator = '--'

/** DNS label limit (RFC 1035). */
export const packageAppHostLabelMaxLength = 63

export const packagePreviewIdPattern = /^[0-9a-f]{24}$/
const previewHostLabelPattern =
	/^p-([0-9a-f]{24})--[a-z0-9]+(?:-[a-z0-9]+)*--[a-z0-9]+(?:-[a-z0-9]+)*$/

export function parsePackagePreviewHostLabel(label: string) {
	return label.length <= packageAppHostLabelMaxLength
		? (previewHostLabelPattern.exec(label)?.[1] ?? null)
		: null
}

export async function buildPackagePreviewHostLabel(input: {
	id: string
	leaf: string
	handle: string
}) {
	const label = `p-${input.id}--${input.leaf}--${input.handle}`
	if (parsePackagePreviewHostLabel(label)) return label
	if (!packagePreviewIdPattern.test(input.id))
		throw new Error('Invalid preview id.')
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(label),
	)
	const hash = Array.from(new Uint8Array(digest).slice(0, 10), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('')
	return `p-${input.id}--h--${hash}`
}

/**
 * `xn--{handle}` has the shape of a punycode A-label, which browsers and IDNA
 * libraries decode or reject.
 */
const packageAppHostLabelReservedLeaves: ReadonlySet<string> = new Set(['xn'])

export function isPackageAppHostLabelReservedPackageLeaf(leaf: string) {
	const normalized = leaf.trim().toLowerCase()
	return (
		packageAppHostLabelReservedLeaves.has(normalized) ||
		normalized.startsWith('p-')
	)
}

export function isLegacyRoutablePackageAppHostLeaf(leaf: string) {
	return !packageAppHostLabelReservedLeaves.has(leaf)
}

export function packageAppHostLabelReservedPackageLeafMessage(leaf: string) {
	const normalized = leaf.trim().toLowerCase() || leaf
	if (normalized.startsWith('p-')) {
		return `Cannot create package: ${JSON.stringify(normalized)} uses the reserved "p-" preview prefix. Choose a different package name leaf.`
	}
	return `Cannot create package: ${JSON.stringify(normalized)} is reserved because a package app host starting with "xn--" reads as an internationalized domain name. Choose a different package name leaf.`
}

export function buildPackageAppHostLabel(input: {
	leaf: string
	handle: string
}) {
	return `${input.leaf.trim().toLowerCase()}${packageAppHostLabelSeparator}${input.handle.trim().toLowerCase()}`
}

/**
 * Null when `{leaf}--{handle}` fits in one DNS label; otherwise copy naming
 * both lengths so the owner knows how much to shorten the package name.
 */
export function getPackageAppHostLabelLengthError(input: {
	leaf: string
	handle: string
}) {
	const label = buildPackageAppHostLabel(input)
	if (label.length <= packageAppHostLabelMaxLength) return null
	const maxLeafLength =
		packageAppHostLabelMaxLength -
		packageAppHostLabelSeparator.length -
		input.handle.trim().length
	return `Package app host "${label}" is ${label.length} characters, over the ${packageAppHostLabelMaxLength} character limit for a hostname label. For @${input.handle.trim().toLowerCase()}, a package with an app needs a name leaf of at most ${maxLeafLength} characters.`
}
