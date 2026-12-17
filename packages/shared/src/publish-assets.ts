// A package can generate public files only under its declared static root.
// Keep the manifest, permissions and server entry points in the pushed tree.
export const assetBuildScript = 'kody:build-assets'
// One per-file limit for checked-in source and generated public files.
export const maxRepoSourceFileBytes = 10 * 1024 * 1024
export const maxGeneratedAssetBytes = 16 * 1024 * 1024
export const maxGeneratedAssets = 1024

export function assetBuildDirectory(text: string): string | null {
	const manifest = JSON.parse(text)
	if (!Object.hasOwn(manifest?.scripts ?? {}, assetBuildScript)) return null
	const assets = manifest.kody?.app?.assets
	const raw = typeof assets === 'string' ? assets : assets?.directory
	const directory =
		typeof raw === 'string' ? raw.replace(/^\.\//, '').replace(/\/$/, '') : ''
	if (
		typeof manifest.scripts[assetBuildScript] !== 'string' ||
		!manifest.scripts[assetBuildScript].trim() ||
		!directory
			.split('/')
			.every(
				(part) =>
					/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part) &&
					part !== 'node_modules',
			)
	) {
		throw new Error(
			'kody:build-assets needs a build script and a dedicated kody.app.assets directory.',
		)
	}
	return directory
}

export function assertGeneratedAssetPath(directory: string, path: string) {
	if (
		!path.startsWith(directory + '/') ||
		path.includes('\\') ||
		/\p{Cc}/u.test(path) ||
		path
			.split('/')
			.some(
				(part) =>
					!part ||
					part === 'node_modules' ||
					(part.startsWith('.') && part !== '.well-known'),
			)
	) {
		throw new Error(
			'Generated files must be public files inside kody.app.assets.',
		)
	}
}
