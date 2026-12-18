import { expect, test } from 'vitest'
import {
	guideMetadataList,
	importGuideCatalog,
} from '../guide-catalog-modules.ts'
import { getGuideById, getGuideBySlug, guides } from './catalog.ts'
import { getIntroGuide, listGuides, loadGuideBySlug } from './web-catalog.ts'
import { docsIntroSlug } from '#universal/docs-nav.ts'

test('deferred web and MCP guides match the complete authored catalog in order', async () => {
	expect((await importGuideCatalog()).guides).toStrictEqual(guides)
	expect(
		guideMetadataList.map(({ headings: _, ...guide }) => guide),
	).toStrictEqual(guides.map(({ body: _, ...guide }) => guide))
	expect(await getIntroGuide()).toStrictEqual(getGuideBySlug(docsIntroSlug))
	for (const guide of guides) {
		expect(await loadGuideBySlug(guide.slug)).toStrictEqual(guide)
	}
	expect(await loadGuideBySlug('package_authoring')).toBeNull()
})

test('guide catalog resolves every guide by id and slug and hides admin guides by default', () => {
	expect(new Set(guides.map((guide) => guide.id)).size).toBe(guides.length)
	expect(new Set(guides.map((guide) => guide.slug)).size).toBe(guides.length)
	for (const guide of guides) {
		expect(getGuideBySlug(guide.slug)?.id).toBe(guide.id)
		expect(getGuideById(guide.id)?.slug).toBe(guide.slug)
	}

	const listedIds = (options?: { includeAdmin: boolean }) =>
		listGuides(options).map((guide) => guide.id)
	expect(getGuideById('admin_events')?.adminOnly).toBe(true)
	expect(listedIds()).not.toContain('admin_events')
	expect(listedIds({ includeAdmin: true })).toContain('admin_events')
})
