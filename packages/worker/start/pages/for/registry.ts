import { createElement, lazy, type ComponentType } from 'react'
import type { ForAudienceSlug } from '#universal/for-audiences.ts'

type PageModule = { Page: ComponentType }

/** Every audience needs a page here; a missing one fails typecheck. */
const loaders: Record<ForAudienceSlug, () => Promise<PageModule>> = {
	business: () => import('./business.tsx'),
	startups: () => import('./startups.tsx'),
	'small-business': () => import('./small-business.tsx'),
	'solo-founders': () => import('./solo-founders.tsx'),
	enterprise: () => import('./enterprise.tsx'),
	nonprofits: () => import('./nonprofits.tsx'),
	engineering: () => import('./engineering.tsx'),
	operations: () => import('./operations.tsx'),
	support: () => import('./support.tsx'),
	sales: () => import('./sales.tsx'),
	marketing: () => import('./marketing.tsx'),
	finance: () => import('./finance.tsx'),
	'hr-recruiting': () => import('./hr-recruiting.tsx'),
	'game-developers': () => import('./game-developers.tsx'),
	'indie-hackers': () => import('./indie-hackers.tsx'),
	'open-source': () => import('./open-source.tsx'),
	'saas-teams': () => import('./saas-teams.tsx'),
	'mobile-apps': () => import('./mobile-apps.tsx'),
	'data-teams': () => import('./data-teams.tsx'),
	'software-agencies': () => import('./software-agencies.tsx'),
	'marketing-agencies': () => import('./marketing-agencies.tsx'),
	'design-studios': () => import('./design-studios.tsx'),
	consultants: () => import('./consultants.tsx'),
	freelancers: () => import('./freelancers.tsx'),
	'it-providers': () => import('./it-providers.tsx'),
	accountants: () => import('./accountants.tsx'),
	'law-firms': () => import('./law-firms.tsx'),
	landscapers: () => import('./landscapers.tsx'),
	'general-contractors': () => import('./general-contractors.tsx'),
	'plumbers-hvac': () => import('./plumbers-hvac.tsx'),
	electricians: () => import('./electricians.tsx'),
	'cleaning-companies': () => import('./cleaning-companies.tsx'),
	roofers: () => import('./roofers.tsx'),
	'auto-shops': () => import('./auto-shops.tsx'),
	'online-stores': () => import('./online-stores.tsx'),
	restaurants: () => import('./restaurants.tsx'),
	'real-estate': () => import('./real-estate.tsx'),
	'property-managers': () => import('./property-managers.tsx'),
	'gyms-studios': () => import('./gyms-studios.tsx'),
	salons: () => import('./salons.tsx'),
	'event-planners': () => import('./event-planners.tsx'),
	'youtubers-podcasters': () => import('./youtubers-podcasters.tsx'),
	newsletters: () => import('./newsletters.tsx'),
	'course-creators': () => import('./course-creators.tsx'),
	musicians: () => import('./musicians.tsx'),
	teachers: () => import('./teachers.tsx'),
	researchers: () => import('./researchers.tsx'),
}

const pages = Object.fromEntries(
	Object.entries(loaders).map(([slug, load]) => [
		slug,
		lazy(async () => ({ default: (await load()).Page })),
	]),
) as unknown as Record<ForAudienceSlug, ComponentType>

const loaded = new Map<ForAudienceSlug, ComponentType>()

/** Load the page chunk before the route renders it. */
export async function preloadForPage(slug: ForAudienceSlug) {
	const { Page } = await loaders[slug]()
	loaded.set(slug, Page)
}

/**
 * The server renders the preloaded page directly. A `lazy` page suspends on a
 * cold isolate, which streams the body into a hidden element that stays hidden
 * without JavaScript. The browser hydrates through `lazy`, inside the route's
 * Suspense boundary, because loaders do not rerun on hydration.
 */
export function renderForPage(slug: ForAudienceSlug) {
	const serverPage =
		typeof document === 'undefined' ? loaded.get(slug) : undefined
	return createElement(serverPage ?? pages[slug], { key: slug })
}
