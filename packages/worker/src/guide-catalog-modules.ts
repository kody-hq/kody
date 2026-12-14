import { guideMetadata } from './generated/guide-metadata.mjs'
import type { Guide, GuideMetadata } from './guides/guide-types.ts'
import { resolveVisibleCatalogGuide } from './guides/resolve-catalog-guide.ts'

/**
 * Lazy access to the full guide catalog, generated from `docs/guides/` by
 * `tools/build-guide-catalog-modules.ts` into `./generated/` (gitignored).
 *
 * `guideMetadataList` is small (frontmatter only, no bodies) and safe to
 * statically import: it costs no per-guide parsing at runtime and adds
 * negligible size to whichever Worker ranks `guide:{id}` search entities
 * or registers `codingGuideGet`.
 *
 * `importGuideCatalog()` returns the full parsed catalog (bodies included).
 * An ordinary dynamic `import()` of an in-repo module — e.g. one that walked
 * the same markdown/TS import graph as `#worker/guides/catalog.ts` — still
 * gets bundled into the single main worker script by Wrangler, so V8 must
 * parse and link that extra code on every isolate cold start even though its
 * *execution* stays deferred until the `import()` call runs. The generated
 * `./generated/guide-catalog.mjs` file stays behind `import()`, so Vite
 * origin emits it as a hashed SSR chunk. The standalone package-app front
 * does not ship the catalog; it uses APP_COMPUTE for guide bodies and
 * section scoring after resolving visibility.
 */

export const guideMetadataList: ReadonlyArray<GuideMetadata> = guideMetadata

export async function importGuideCatalog(): Promise<{
	guides: ReadonlyArray<Guide>
}> {
	if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
		throw new Error('Guide catalog is not bundled on the package-app front.')
	}
	return import('./generated/guide-catalog.mjs')
}

export async function loadVisibleGuide(
	requestedId: string,
	options: { includeAdmin: boolean },
): Promise<{ guide: Guide; aliasSection?: string }> {
	if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
		const { guide: metadata, aliasSection } = resolveVisibleCatalogGuide(
			guideMetadataList,
			requestedId,
			options,
		)
		const { appCompute } = await import('./app-compute-binding.ts')
		const { headings: _, ...guide } = metadata
		return {
			guide: {
				...guide,
				body: await appCompute().readGuideBody(guide.id, options.includeAdmin),
			},
			...(aliasSection && { aliasSection }),
		}
	}
	const { guides } = await importGuideCatalog()
	return resolveVisibleCatalogGuide(guides, requestedId, options)
}
