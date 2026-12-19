import { QueryClient } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import {
	resourceSearchOptions,
	visibleResourceSearchHits,
} from './resource-search.ts'

test('only reuse a complete, fresh inventory in the same dialog and membership', async () => {
	const client = new QueryClient()
	const access = {
		username: 'reader',
		role: 'owner',
		personal: true,
		dialogId: 'first',
	}
	const data = {
		orgSlug: 'team',
		kind: 'job' as const,
		mode: 'all' as const,
		query: '',
		preferredIds: [],
	}
	const request = vi.fn(async () => [])
	const base = resourceSearchOptions(client, access, data, request)
	const item = { id: 'one', title: 'One', kind: 'job', icon: 'briefcase' }
	const signal = new AbortController().signal
	const search = (scope = access, slug = 'team') =>
		resourceSearchOptions(
			client,
			scope,
			{ ...data, query: 'one', orgSlug: slug },
			request,
		).queryFn({ signal })
	try {
		client.setQueryData(base.queryKey, [item])
		expect(await search()).toEqual([item])
		expect(request).not.toHaveBeenCalled()
		for (const scope of [
			{ ...access, role: 'member' },
			{ ...access, username: 'other' },
			{ ...access, personal: false },
			{ ...access, dialogId: 'second' },
		]) {
			expect(await search(scope)).toEqual([])
		}
		expect(await search(access, 'another')).toEqual([])
		await client.invalidateQueries({ queryKey: base.queryKey })
		expect(await search()).toEqual([])
		client.setQueryData(base.queryKey, Array(40).fill(item))
		expect(await search()).toEqual([])
		client.setQueryData(base.queryKey, [item], {
			updatedAt: Date.now() - 16000,
		})
		expect(await search()).toEqual([])
		expect(request).toHaveBeenCalledTimes(8)
	} finally {
		client.clear()
	}
})

test('memory results cannot complete a different query even for a single match', async () => {
	const client = new QueryClient()
	const access = {
		username: 'reader',
		role: 'owner',
		personal: true,
		dialogId: 'dialog',
	}
	const request = vi.fn(async () => [])
	const options = (query: string) =>
		resourceSearchOptions(
			client,
			access,
			{
				orgSlug: 'personal',
				kind: 'memory',
				mode: 'all',
				query,
				preferredIds: [],
			},
			request,
		)
	try {
		client.setQueryData(options('').queryKey, [{ id: 'one' }])
		const signal = new AbortController().signal
		expect(await options('new').queryFn({ signal })).toEqual([])
		expect(request).toHaveBeenCalledWith({
			signal,
			data: expect.objectContaining({ query: 'new' }),
		})
	} finally {
		client.clear()
	}
})

test('visible hits stay on a successful observer during a background refetch', () => {
	const hits = [{ id: 'credential:team:one' }]
	expect(
		visibleResourceSearchHits({
			isEnabled: true,
			isSuccess: true,
			data: hits,
		}),
	).toBe(hits)
	expect(
		visibleResourceSearchHits({
			isEnabled: true,
			isSuccess: false,
			data: hits,
		}),
	).toEqual([])
	expect(
		visibleResourceSearchHits({
			isEnabled: false,
			isSuccess: true,
			data: hits,
		}),
	).toEqual([])
	expect(
		visibleResourceSearchHits({
			isEnabled: true,
			isSuccess: true,
			data: undefined,
		}),
	).toEqual([])
})
