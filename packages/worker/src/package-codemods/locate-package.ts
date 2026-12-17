import type { PackageCodemodContext } from './types.ts'

const packageManifestPath = 'package.json'

function normalizeSnapshotPath(path: string) {
	return path.trim().replace(/^\/+/, '')
}

/**
 * The package's manifest key and its own files, keyed as in the snapshot. A
 * nested package (`sourceRoot` below the repo root) may arrive keyed from the
 * repo root, so only files under its root are its own, or keyed from its
 * source root, so every file is.
 */
export function locatePackage(
	files: Record<string, string>,
	context: PackageCodemodContext,
) {
	const root = normalizeSnapshotPath(context.sourceRoot ?? '').replace(
		/\/+$/,
		'',
	)
	const manifestPath = normalizeSnapshotPath(
		context.manifestPath ?? packageManifestPath,
	)
	const prefix = `${root}/`
	const keyFor = (path: string) =>
		Object.keys(files).find((key) => normalizeSnapshotPath(key) === path)
	const underRoot = root !== '' && manifestPath.startsWith(prefix)
	const repoKey = keyFor(manifestPath)
	if (underRoot && repoKey !== undefined) {
		return {
			manifestKey: repoKey,
			files: Object.fromEntries(
				Object.entries(files).filter(([key]) =>
					normalizeSnapshotPath(key).startsWith(prefix),
				),
			),
		}
	}
	const relativeManifest = underRoot
		? manifestPath.slice(prefix.length)
		: manifestPath
	return { manifestKey: keyFor(relativeManifest) ?? relativeManifest, files }
}
