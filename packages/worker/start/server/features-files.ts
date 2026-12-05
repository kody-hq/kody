import { createServerFn } from '@tanstack/react-start'

/** Picks the hero's agents on the server so hydration renders the same ones. */
export const loadFilesFeature = createServerFn({ method: 'GET' }).handler(
	async () => {
		const { pickWalkthroughHostPair } =
			await import('../../universal/walkthrough-hosts.ts')
		const agents = pickWalkthroughHostPair().map(({ label, icon }) => ({
			label,
			icon,
		}))
		return { agents }
	},
)
