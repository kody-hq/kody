import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
	getCommunityListingHref,
	parseListingOwnerUsername,
} from '#universal/community-links.ts'
import {
	type Command,
	commandResultLimit,
	rankCommands,
} from '../commands/model.ts'

/** Rank authorized metadata before applying the destination and action caps. */
export const searchCommands = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			query: z.string().max(200),
			mode: z.enum(['all', 'resources', 'actions']).default('all'),
			preferredIds: z.array(z.string().max(512)).max(40).default([]),
			kind: z.enum(['repository', 'job', 'credential', 'memory', 'workflow']),
		}),
	)
	.handler(async ({ data }): Promise<Array<Omit<Command, 'run'>>> => {
		const base = `/@${data.orgSlug}/-/`

		const preferences = Object.fromEntries(
			data.preferredIds.map((id) => [
				id,
				{ count: 0, lastUsed: 0, pinned: true },
			]),
		)
		const rank = (commands: Array<Command>) => {
			const ranked = rankCommands(
				commands.filter(
					(command) =>
						data.mode === 'all' ||
						(data.mode === 'actions'
							? command.kind === 'action'
							: command.kind !== 'action'),
				),
				data.query,
				preferences,
				undefined,
				{ literal: true },
			)
			if (data.kind === 'job' && data.mode === 'all') {
				const destinations = ranked
					.filter((command) => command.kind === 'job')
					.slice(0, 20)
				const actions = ranked
					.filter((command) => command.kind === 'action')
					.slice(0, commandResultLimit - destinations.length)
				const selected = new Set([...destinations, ...actions])
				return ranked.filter((command) => selected.has(command))
			}
			return ranked.slice(0, commandResultLimit)
		}
		if (data.kind === 'memory') {
			const { loadCommandMemories } = await import('./command-memories.ts')
			const memories = await loadCommandMemories(
				data.orgSlug,
				data.query,
				data.preferredIds.map((id) =>
					id.replace(`memory:${data.orgSlug}:`, ''),
				),
			)
			return rank(
				memories.map((item) => ({
					id: `memory:${data.orgSlug}:${item.id}`,
					title: item.subject,
					subtitle: item.category ?? 'Memory',
					keywords: item.tags,
					href: `${base}memories/${encodeURIComponent(item.id)}`,
					kind: 'memory',
					icon: 'book',
				})),
			)
		}
		const { commandResourcePages } = await import('./command-resources.ts')
		// All pages use the same ranking. Adding candidates cannot increase the
		// number of action slots, so only the best 40 need to survive each page.
		let best: Array<Command> = []
		for await (const page of commandResourcePages(data.orgSlug, data.kind)) {
			best = rank([...best, ...page])
		}
		return best
	})

export const searchCommunityCommands = createServerFn({ method: 'GET' })
	.validator(z.object({ query: z.string().trim().max(200) }))
	.handler(async ({ data }): Promise<Array<Omit<Command, 'run'>>> => {
		if (!data.query) return []
		const [{ withWebsiteRead }, { searchCommunityListings }] =
			await Promise.all([
				import('./mutation-context.ts'),
				import('../../src/community/service.ts'),
			])
		return withWebsiteRead({}, async ({ env }) => {
			const listings = await searchCommunityListings({
				env,
				query: data.query,
				limit: 10,
				excludeHiddenPackages: true,
			})
			return listings.map((listing) => {
				const owner = parseListingOwnerUsername(listing.name)
				return {
					id: `community:${listing.id}`,
					title: listing.name,
					subtitle: owner ? `@${owner}` : undefined,
					href: getCommunityListingHref({
						listingId: listing.id,
						listingName: listing.name,
						kodyId: listing.kodyId,
					}),
					kind: 'repository',
					icon: 'box',
				}
			})
		})
	})
