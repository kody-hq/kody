import { getPackageAppEntryPath } from '#worker/package-registry/manifest.ts'
import type { loadServingPackageSourceBySourceId } from '#worker/package-registry/source.ts'

export const staticEntryPath = 'src/static-app.ts'
export const staticEntry =
	"export default () => new Response('Not found', { status: 404 })\n"
export const fullStackPreviewsUnavailable =
	'Full-stack package app previews are not supported yet. Create a standalone preview from built static assets instead.'

export function isStaticPreviewSource(
	source: Awaited<ReturnType<typeof loadServingPackageSourceBySourceId>>,
) {
	return (
		getPackageAppEntryPath(source.manifest) === staticEntryPath &&
		source.files[staticEntryPath] === staticEntry
	)
}
