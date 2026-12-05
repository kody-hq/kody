import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const readBlackFridayWorkspaceOffer = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ loadBlackFridayBanner },
			{ orgBillingPath },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('../campaigns/black-friday-2026/server.ts'),
			import('#universal/org-pages.ts'),
		])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'billing',
			returnTo: orgBillingPath(data.orgSlug),
		})
		const offer = await loadBlackFridayBanner({
			env: bindings,
			user,
			organizations: [{ slug: data.orgSlug }],
			now: new Date(),
		})
		return offer?.audience === 'free' && offer.orgSlugs.includes(data.orgSlug)
	})
