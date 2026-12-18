export function normalizePackageAppAssetsPath(path: string): string | null {
	const normalized = path.trim().replace(/^\.\//, '').replace(/\/+$/, '')
	if (
		normalized.includes('\\') ||
		normalized.includes('\0') ||
		/^[A-Za-z]:/.test(normalized) ||
		normalized
			.split('/')
			.some((segment) => !segment || segment === '.' || segment === '..')
	) {
		return null
	}
	return normalized
}

/** An output root may be hidden (e.g. .output/public). Restrictions on
 * public file names apply to the paths within this directory. */
export function isExternalAssetDirectory(directory: string) {
	return (
		normalizePackageAppAssetsPath(directory) === directory &&
		!/\p{Cc}/u.test(directory) &&
		!directory
			.split('/')
			.some((part) => part === 'node_modules' || part === '.git')
	)
}

export function readPackageAppAssetsDirectoryValue(assets: unknown) {
	if (typeof assets === 'string') return assets
	if (assets && typeof assets === 'object' && 'directory' in assets) {
		if (typeof assets.directory === 'string') return assets.directory
	}
	return undefined
}
