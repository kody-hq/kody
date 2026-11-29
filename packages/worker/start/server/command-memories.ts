import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerOnlyFn } from '@tanstack/react-start'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { loadScopedCollection } from './collection-context.ts'
import { searchMemoryMetadata } from '#mcp/memory/repo.ts'

export const loadCommandMemories = createServerOnlyFn(
	Effect.fn('command-memories.loadCommandMemories.createServerOnlyFn')(
		function* (orgSlug: string, query: string, preferredIds: string[]) {
			const { bindings, user } = yield* loadScopedCollection({
				orgSlug,
				section: 'memories',
				returnTo: `/@${orgSlug}/-/memories`,
			})
			const ownerId = ownerIdFromCaller({
				request: user.request,
				user: user.mcpUser,
			})
			return yield* legacy('searchMemoryMetadata', () =>
				searchMemoryMetadata(bindings.APP_DB, ownerId, query, preferredIds),
			)
		},
	),
)
