import { expect, test } from 'vitest'
import {
	countCommunityListingsByCategory,
	inferCommunityListingCategoryFromTags,
	parseCommunityListingCategory,
	readStoredCommunityListingCategory,
	resolveCommunityListingCategory,
	visibleCommunityBrowseCategories,
} from './community-categories.ts'

test('community categories parse a closed set and resolve from tags when unset', () => {
	expect(parseCommunityListingCategory('Integrations')).toBe('integrations')
	expect(parseCommunityListingCategory('other')).toBe('other')
	expect(parseCommunityListingCategory('bogus')).toBeNull()

	expect(inferCommunityListingCategoryFromTags(['github', 'issues'])).toBe(
		'integrations',
	)
	expect(inferCommunityListingCategoryFromTags(['zero-auth', 'github'])).toBe(
		'examples',
	)
	expect(
		inferCommunityListingCategoryFromTags(['meal', 'grocery', 'planning']),
	).toBe('productivity')
	expect(inferCommunityListingCategoryFromTags(['unrelated'])).toBeNull()

	expect(
		resolveCommunityListingCategory({
			category: 'utilities',
			tags: ['github'],
		}),
	).toBe('utilities')
	expect(
		resolveCommunityListingCategory({
			category: 'other',
			tags: ['discord'],
		}),
	).toBe('integrations')
	expect(resolveCommunityListingCategory({ tags: [] })).toBe('other')
	expect(readStoredCommunityListingCategory('other')).toBe('other')
	expect(readStoredCommunityListingCategory('Integrations')).toBe(
		'integrations',
	)
	expect(readStoredCommunityListingCategory('bogus')).toBe('other')

	const counts = countCommunityListingsByCategory([
		{ category: 'integrations' as const },
		{ category: 'integrations' as const },
		{ category: 'examples' as const },
	])
	expect(counts).toEqual({
		integrations: 2,
		examples: 1,
		productivity: 0,
		apps: 0,
		utilities: 0,
		other: 0,
	})
	expect(visibleCommunityBrowseCategories({ counts, selected: null })).toEqual([
		'integrations',
		'examples',
	])
	expect(
		visibleCommunityBrowseCategories({
			counts: countCommunityListingsByCategory([]),
			selected: 'apps',
		}),
	).toEqual(['apps'])
	expect(
		visibleCommunityBrowseCategories({
			counts: countCommunityListingsByCategory([]),
			selected: null,
		}),
	).toEqual([])
})
