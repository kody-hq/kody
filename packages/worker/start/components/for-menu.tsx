/** @jsxImportSource @emotion/react */
import { NavMenu, type NavMenuItem } from './nav-menu.tsx'
import {
	forAudienceHref,
	forAudiences,
	forCategories,
	type ForCategoryId,
} from '#universal/for-audiences.ts'

/** Pages with their own route, listed first in their category. */
const standalonePages: Partial<Record<ForCategoryId, NavMenuItem>> = {
	companies: {
		href: '/for/business',
		name: 'Business',
		description: 'A shared home for your team and its agents.',
	},
	teams: {
		href: '/for/internal-tools',
		name: 'Internal tools',
		description: 'One home for the tools your agents build.',
	},
}

const groups = forCategories.map((category) => {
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
				})),
		],
	}
})

type Props = { currentPathname: string; mobile?: boolean }

export function ForMenu(props: Props) {
	return (
		<NavMenu
			id="for"
			label="Solutions"
			pathPrefix="/for"
			content={{ groups }}
			currentPathname={props.currentPathname}
			mobile={props.mobile}
		/>
	)
}
