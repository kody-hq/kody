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

export function readPackageAppAssetsDirectoryValue(assets: unknown) {
	if (typeof assets === 'string') return assets
	if (assets && typeof assets === 'object' && 'directory' in assets) {
		if (typeof assets.directory === 'string') return assets.directory
	}
	return undefined
}

export const uploadedPackageAppAssetMaxFiles = 2000
export const uploadedPackageAppAssetMaxFileBytes = 95 * 1024 * 1024
export const uploadedPackageAppAssetMaxBytes = 512 * 1024 * 1024

export type UploadedPackageAppAssetFile = {
	path: string
	sha256: string
	size: number
}
