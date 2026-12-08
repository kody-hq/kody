import {
	MutationObserver,
	QueryClient,
	QueryObserver,
} from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { mcpServerMutationOptions } from './pages/account-mcp-server-mutation.ts'

test.each([false, true])(
	'MCP server reconciliation preserves submitted scope after response loss: %s',
	async (lost) => {
		const client = new QueryClient()
		const key = ['page', 'actor-a', 'loadMcpServersPage', { orgSlug: 'org-a' }]
		const otherOrg = [
			'page',
			'actor-a',
			'loadMcpServersPage',
			{ orgSlug: 'org-b' },
		]
		const otherActor = [
			'page',
			'actor-b',
			'loadMcpServersPage',
			{ orgSlug: 'org-a' },
		]
		for (const entry of [key, otherOrg, otherActor])
			client.setQueryData(entry, {})
		const scope = { actorKey: 'actor-a', orgSlug: 'org-a' }
		const observer = new MutationObserver(
			client,
			mcpServerMutationOptions(client, scope, async (_id: string) => {
				scope.actorKey = 'actor-b'
				scope.orgSlug = 'org-b'
				if (lost) throw new Error('Response lost')
				return { ok: true }
			}),
		)
		await observer.mutate('server-1').catch(() => undefined)
		expect(client.getQueryState(key)?.isInvalidated).toBe(true)
		expect(client.getQueryState(otherOrg)?.isInvalidated).toBe(false)
		expect(client.getQueryState(otherActor)?.isInvalidated).toBe(false)
		client.clear()
	},
)

test.each([false, true])(
	'active MCP page refetches persisted state after settlement, lost response: %s',
	async (lost) => {
		const client = new QueryClient()
		const key = ['page', 'actor-a', 'loadMcpServersPage', { orgSlug: 'org-a' }]
		client.setQueryData(key, { enabled: true })
		let enabled = true
		let reads = 0
		const page = new QueryObserver(client, {
			queryKey: key,
			staleTime: Infinity,
			queryFn: async () => {
				reads++
				return { enabled }
			},
		})
		const unsubscribe = page.subscribe(() => {})
		const mutation = new MutationObserver(
			client,
			mcpServerMutationOptions(
				client,
				{ actorKey: 'actor-a', orgSlug: 'org-a' },
				async (_id: string) => {
					enabled = false
					if (lost) throw new Error('Response lost')
					return { ok: true }
				},
			),
		)
		await mutation.mutate('server-1').catch(() => undefined)
		expect(reads).toBe(1)
		expect(client.getQueryData(key)).toEqual({ enabled: false })
		unsubscribe()
		client.clear()
	},
)

test.each([false, true])(
	'Close during a pending MCP write still shows the committed status in Credentials, lost response: %s',
	async (lost) => {
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		})
		const credentials = [
			'page',
			'actor-a',
			'loadCredentialsPage',
			{ orgSlug: 'org-a', credentialId: 'server-1' },
		]
		let enabled = true
		let releaseWrite!: () => void
		let releaseRead!: () => void
		const mutation = new MutationObserver(
			client,
			mcpServerMutationOptions(
				client,
				{ actorKey: 'actor-a', orgSlug: 'org-a' },
				async (_id: string) => {
					await new Promise<void>((resolve) => {
						releaseWrite = resolve
					})
					enabled = false
					if (lost) throw new Error('Response lost')
					return { ok: true }
				},
			),
		)
		const settled = mutation.mutate('server-1').catch(() => undefined)
		await vi.waitFor(() => expect(releaseWrite).toBeTypeOf('function'), {
			interval: 1,
		})
		const read = vi.fn(async () => {
			const snapshot = enabled
			if (snapshot)
				await new Promise<void>((resolve) => {
					releaseRead = resolve
				})
			return { enabled: snapshot }
		})
		const close = client.fetchQuery({ queryKey: credentials, queryFn: read })
		await vi.waitFor(() => expect(releaseRead).toBeTypeOf('function'), {
			interval: 1,
		})
		releaseWrite()
		await Promise.resolve()
		releaseRead()
		await expect(close).resolves.toEqual({ enabled: true })
		await settled
		expect(read).toHaveBeenCalledTimes(2)
		expect(client.getQueryData(credentials)).toEqual({ enabled: false })
		client.clear()
	},
)
