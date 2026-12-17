// A package can generate public files only under its declared static root.
// Keep the manifest, permissions and server entry points in the pushed tree.
export const assetBuildScript = 'kody:build-assets'
// Generated assets are uploaded separately from the source tree.
export const maxRepoSourceFileBytes = 10 * 1024 * 1024
export const maxGeneratedAssetFileBytes = 95 * 1024 * 1024
export const maxGeneratedAssetBytes = 512 * 1024 * 1024
export const maxGeneratedAssets = 2000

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

export function isGeneratedAssetPath(path: string) {
	return (
		!path.includes('\\') &&
		!/\p{Cc}/u.test(path) &&
		path
			.split('/')
			.every(
				(part) =>
					part.length > 0 &&
					part !== 'node_modules' &&
					(!part.startsWith('.') || part === '.well-known'),
			)
	)
}
