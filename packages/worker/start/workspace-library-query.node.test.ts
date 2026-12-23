import { QueryClient } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { loadWorkspaceLibrary } from '#start/server/org-management'
import {
	workspaceLibraryQuery,
	type SavedWork,
} from './workspace-library-query.ts'

vi.mock('#start/server/org-management', () => ({
	loadWorkspaceLibrary: vi.fn(),
}))

const ids = (prefix: string, n: number) =>
	Array.from({ length: n }, (_, i) => prefix + i)

test('unavailable shortcuts are skipped in bounded batches without fetching more when a section fills', async () => {
	const load = vi.mocked(loadWorkspaceLibrary)
	const pinned = ids('pin', 68)
	const recent = ids('recent', 36)
	const visible = new Set([...pinned.slice(32), ...recent.slice(24)])
	load.mockImplementation(async ({ data }) => ({
		personal: true,
		hasAgent: null,
		inventoryUnavailable: false,
		items: (data.packageSlugs ?? [])
			.filter((id) => visible.has(id))
			.map((kodyId) => ({ kodyId }) as SavedWork),
	}))
	const client = new QueryClient()
	const result = await client.fetchQuery(
		workspaceLibraryQuery('actor', {
			slug: 'acme',
			shortcuts: { pinned, recent, pathname: '/@acme/-/jobs' },
		}),
	)
	expect(load.mock.calls.map(([{ data }]) => data.packageSlugs)).toEqual([
		[...pinned.slice(0, 32), ...recent.slice(0, 12)],
		[...pinned.slice(32, 64), ...recent.slice(12, 24)],
		recent.slice(24),
	])
	expect(result.items.map((item) => item.kodyId)).toContain('pin32')
	expect(result.items.map((item) => item.kodyId)).toContain('recent24')
	client.clear()
})
