import { createServerOnlyFn } from '@tanstack/react-start'
import { loadScopedCollection } from './collection-context.ts'
import { searchMemoryMetadata } from '#mcp/memory/repo.ts'

export const loadCommandMemories = createServerOnlyFn(
	async (orgSlug: string, query: string, preferredIds: Array<string>) => {
		const { bindings, user } = await loadScopedCollection({
			orgSlug,
			section: 'memories',
			returnTo: `/@${orgSlug}/-/memories`,
		})
		const ownerId = user.request.org.id
		return searchMemoryMetadata(bindings.APP_DB, ownerId, query, preferredIds)
	},
)
