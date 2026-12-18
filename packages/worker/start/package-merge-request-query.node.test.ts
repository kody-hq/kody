import { QueryClient, isCancelledError } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { invalidateWorkspaceOpenMergeRequests } from './package-merge-request-query.ts'

vi.mock('#start/server/package-merge-request-review', () => ({
	loadPackageMergeRequestDiff: vi.fn(),
	loadPackageMergeRequestReview: vi.fn(),
}))

test('cancels pending reads and invalidates cached open requests for the matching workspace and actor', async () => {
	const client = new QueryClient()
	const key = (
		actor: string,
		slug: string,
		includeOpenMergeRequests = true,
	) => [
		'page',
		actor,
		'loadOrgRepositories',
		{ slug, includeOpenMergeRequests },
	]
	const cachedKey = key('actor', 'example')
	const pendingKey = key('actor', 'EXAMPLE')
	const unrelatedKeys = [
		key('actor', 'other'),
		key('other-actor', 'example'),
		key('actor', 'example', false),
	]
	for (const queryKey of [cachedKey, ...unrelatedKeys]) {
		client.setQueryData(queryKey, ['old request'])
	}
	let signal: AbortSignal | undefined
	let resolveStaleResponse: (value: Array<string>) => void = () => {}
	const staleResponse = new Promise<Array<string>>((resolve) => {
		resolveStaleResponse = resolve
	})
	const read = client
		.fetchQuery({
			queryKey: pendingKey,
			queryFn: (context) => {
				signal = context.signal
				return staleResponse
			},
		})
		.catch((error: unknown) => error)

	await invalidateWorkspaceOpenMergeRequests(client, 'actor', 'example')
	expect(signal?.aborted).toBe(true)
	resolveStaleResponse(['old request'])
	expect(isCancelledError(await read)).toBe(true)
	expect(client.getQueryData(pendingKey)).toBeUndefined()
	expect(client.getQueryState(cachedKey)?.isInvalidated).toBe(true)
	for (const queryKey of unrelatedKeys) {
		expect(client.getQueryState(queryKey)?.isInvalidated).toBe(false)
	}
})
