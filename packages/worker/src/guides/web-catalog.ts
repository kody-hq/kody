import {
	guideMetadataList,
	importGuideCatalog,
} from '../guide-catalog-modules.ts'
import type { Guide, GuideMetadata } from './guide-types.ts'
import {
	docsIntroSlug,
	docsNav,
	visibleDocsNav,
	type DocsNavSection,
} from '#universal/docs-nav.ts'

// The sitemap, connection list and section indexes need only metadata.
// Load bodies from the same deferred module used by codingGuideGet.
const guidesBySlug = new Map(
	guideMetadataList.map((guide) => [guide.slug, guide]),
)

export async function loadGuideBySlug(slug: string): Promise<Guide | null> {
	if (!guidesBySlug.has(slug)) return null
	const { guides } = await importGuideCatalog()
	return guides.find((guide) => guide.slug === slug) ?? null
}

/** The introduction article rendered at `/docs`. */
export async function getIntroGuide(): Promise<Guide> {
	const intro = await loadGuideBySlug(docsIntroSlug)
	if (!intro) {
		throw new Error(`Missing introduction doc "${docsIntroSlug}".`)
	}
	return intro
}

type ListGuidesOptions = {
	/** When true, include admin-only docs. Default is public docs only. */
	includeAdmin?: boolean
}

function guideIsAdvertised(
	guide: GuideMetadata,
	includeAdmin: boolean,
): boolean {
	if (guide.unadvertised) return false
	if (guide.adminOnly && !includeAdmin) return false
	return true
}

/**
 * Advertised provider (connection) docs, alphabetically by provider name —
 * the order `/docs/connect` renders.
 */
export function listProviderGuides(): ReadonlyArray<GuideMetadata> {
	return guideMetadataList
		.filter((guide) => !guide.unadvertised && guide.category === 'provider')
		.toSorted((a, b) => (a.provider ?? '').localeCompare(b.provider ?? ''))
}

/**
 * Every advertised doc in reading order (sidebar order: platform sections,
 * then providers, then help). Used by sitemap, `llms.txt`, and surfaces that
 * need every advertised doc. Admin-only docs stay out unless `includeAdmin`.
 */
export function listGuides(
	options?: ListGuidesOptions,
): ReadonlyArray<GuideMetadata> {
	const includeAdmin = options?.includeAdmin === true
	return guideMetadataList.filter((guide) =>
		guideIsAdvertised(guide, includeAdmin),
	)
}

type GuidesBySection = {
	section: DocsNavSection
	guides: ReadonlyArray<GuideMetadata>
}

/** Advertised docs grouped by docs-nav section, in reading order. */
export function listGuidesBySection(
	options?: ListGuidesOptions,
): ReadonlyArray<GuidesBySection> {
	const includeAdmin = options?.includeAdmin === true
	return visibleDocsNav(includeAdmin).map((section) => ({
		section,
		guides: section.items
			.map((item) => guidesBySlug.get(item.slug))
			.filter((guide): guide is GuideMetadata =>
				Boolean(guide && guideIsAdvertised(guide, includeAdmin)),
			),
	}))
}

/** Index / API summary shape (no markdown body). */
type GuideSummary = {
	slug: string
	id: string
	title: string
	summary: string
	category: Guide['category']
	audience: Guide['audience']
	section: string | null
	provider: string | null
	lastVerified: string | null
}

export function toGuideSummary(guide: GuideMetadata): GuideSummary {
	const section = docsNav.find((candidate) =>
		candidate.items.some((item) => item.slug === guide.slug),
	)
	return {
		slug: guide.slug,
		id: guide.id,
		title: guide.title,
		summary: guide.summary,
		category: guide.category,
		audience: guide.audience,
		section: section?.id ?? null,
		provider: guide.provider,
		lastVerified: guide.lastVerified,
	}
}
