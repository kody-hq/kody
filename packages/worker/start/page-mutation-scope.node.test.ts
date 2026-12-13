import { expect, test, vi } from 'vitest'
import {
	MutationObserver,
	QueryObserver,
	QueryClient,
	type MutationObserverOptions,
	type QueryKey,
} from '@tanstack/react-query'
import { creditSettingsMutationOptions } from './credit-settings-mutation.ts'
import { orgSettingsMutationOptions } from './org-settings-mutation.ts'
import { orgDomainMutationOptions } from './pages/org-domain-mutation.ts'
import { orgPeopleMutationOptions } from './pages/org-people-mutation.ts'
import { secretMutationOptions } from './secret-mutation.ts'

type Input = { orgSlug: string }
type Result = { ok: boolean }
type Send = (input: { data: Input }) => Promise<Result>

function checkMutationScope<TContext>(
	name: string,
	resource: string,
	options: (
		client: QueryClient,
		key: QueryKey,
		slug: string,
		send: Send,
	) => MutationObserverOptions<Result, Error, Input, TContext>,
	related?: string,
) {
	function key(slug: string, actor = 'actor-a'): QueryKey {
		return [
			'page',
			actor,
			resource,
			resource === 'loadOrgSettings' || resource === 'loadOrgMembers'
				? { slug }
				: { orgSlug: slug },
		]
	}
	test(`${name} retains the accepted result when the confirmation read fails`, async () => {
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		})
		const queryKey = key('team-a')
		client.setQueryData(queryKey, {})
		const read = vi.fn(async () => {
			throw new Error('Read temporarily unavailable')
		})
		const page = new QueryObserver(client, {
			queryKey,
			queryFn: read,
			staleTime: Infinity,
		})
		const unsubscribe = page.subscribe(() => {})
		const accepted =
			resource === 'loadOrgMembers'
				? {
						ok: true,
						inviteLink: {
							url: 'https://kody.test/join/token',
							token: 'token',
							expiresAt: '2026-11-01',
						},
					}
				: { ok: true }
		const send = vi.fn(async (_input: { data: Input }) => accepted)
		const mutation = new MutationObserver(
			client,
			options(client, queryKey, 'team-a', send),
		)
		await expect(mutation.mutate({ orgSlug: 'team-a' })).resolves.toEqual(
			accepted,
		)
		expect(send).toHaveBeenCalledWith({ data: { orgSlug: 'team-a' } })
		expect(read).toHaveBeenCalledOnce()
		expect(client.getQueryState(queryKey)?.status).toBe('error')
		unsubscribe()
		client.clear()
	})
	test.each(['accepted', 'lost response'])(
		`${name} invalidates only the submitted actor and organization after navigation (%s)`,
		async (outcome) => {
			const client = new QueryClient()
			const submitted = key('team-a')
			const destination = key('team-b')
			const otherActor = key('team-a', 'actor-b')
			const affected = [submitted]
			if (related)
				affected.push(['page', 'actor-a', related, { orgSlug: 'team-a' }])
			for (const scope of [...affected, destination, otherActor])
				client.setQueryData(scope, {})
			let respond!: () => void
			const send = vi.fn(async () => {
				await new Promise<void>((resolve) => {
					respond = resolve
				})
				if (outcome === 'lost response') throw new Error('Response lost')
				return { ok: true }
			})
			const observer = new MutationObserver(
				client,
				options(client, submitted, 'team-a', send),
			)
			const unsubscribe = observer.subscribe(() => {})
			const pending = observer.mutate({ orgSlug: 'team-a' })
			await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
			observer.setOptions(options(client, destination, 'team-b', send))
			unsubscribe()
			respond()
			if (outcome === 'accepted') {
				await expect(pending).resolves.toEqual({ ok: true })
			} else {
				await expect(pending).rejects.toThrow('Response lost')
			}
			for (const scope of affected)
				expect(client.getQueryState(scope)?.isInvalidated).toBe(true)
			expect(client.getQueryState(destination)?.isInvalidated).toBe(false)
			expect(client.getQueryState(otherActor)?.isInvalidated).toBe(false)
			client.clear()
		},
	)
}

checkMutationScope(
	'credit settings',
	'loadUsagePage',
	(client, key, _slug, send) =>
		creditSettingsMutationOptions(client, key, send),
	'loadBillingPage',
)
checkMutationScope('domains', 'loadOrgSettings', (client, key, _slug, send) =>
	orgDomainMutationOptions(client, key, send),
)
checkMutationScope(
	'organization settings',
	'loadOrgSettings',
	(client, key, _slug, send) =>
		orgSettingsMutationOptions(client, key, 'actor-a', send),
)
checkMutationScope(
	'invitations',
	'loadOrgMembers',
	(client, key, _slug, send) => orgPeopleMutationOptions(client, key, send),
)
checkMutationScope(
	'secrets',
	'loadSecretsPage',
	(client, _key, slug, send) =>
		secretMutationOptions(
			client,
			'actor-a',
			slug,
			['loadSecretsPage', 'loadSecretProvidersPage'],
			send,
		),
	'loadSecretProvidersPage',
)
