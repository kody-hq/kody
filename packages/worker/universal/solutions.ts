import {
	forAudienceHref,
	forAudiences,
	forCategories,
	type ForCategoryId,
} from './for-audiences.ts'

/** Pages with their own route, listed first in their category. */
const standalonePages: Partial<
	Record<
		ForCategoryId,
		{ href: string; name: string; description: string; summary: string }
	>
> = {
	teams: {
		href: '/for/internal-tools',
		name: 'Internal tools',
		summary: 'Give each team tools with the right access and approval rules.',
		description: 'One home for the tools your agents build.',
	},
}

export const solutionGroups = forCategories.map((category) => {
	const standalone = standalonePages[category.id]
	return {
		...category,
		items: [
			...(standalone ? [standalone] : []),
			...forAudiences
				.filter((audience) => audience.category === category.id)
				.map((audience) => ({
					href: forAudienceHref(audience.slug),
					name: audience.name,
					description: audience.menu,
					summary: audience.description,
				})),
		],
	}
})
