import { onlineManager, useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import type { BuildFilters } from '#universal/builds.ts'
import { watchBuilds } from '#start/server/builds'
import { buildDetailQuery, buildListQuery } from '../builds-query.ts'
import { isPageAccessError } from '../page-query.ts'
import { useHydrated } from '../components/use-hydrated.ts'
import type { BuildUpdate } from '#worker/app/build-feed.ts'
import type { BuildDetail } from './build-pipeline.ts'

export async function* buildUpdates(
	response: Response,
): AsyncGenerator<BuildUpdate> {
	if (
		!response.ok ||
		!response.body ||
		!response.headers.get('content-type')?.startsWith('application/x-ndjson')
	)
		throw new Error('Could not open the build stream.')
	const reader = response.body.getReader()
	const decoder = new TextDecoder()
	let pending = ''
	let done = false
	try {
		while (!done) {
			const chunk = await reader.read()
			done = chunk.done
			pending += decoder.decode(chunk.value, { stream: !done })
			let start = 0
			let end = pending.indexOf('\n')
			while (end >= 0) {
				if (end > start)
					yield JSON.parse(pending.slice(start, end)) as BuildUpdate
				start = end + 1
				end = pending.indexOf('\n', start)
			}
			pending = pending.slice(start)
		}
		if (pending) throw new Error('The last build update was incomplete.')
	} finally {
		if (!done) await reader.cancel()
		reader.releaseLock()
	}
}

export function mergeBuildUpdate(
	previous: BuildDetail | undefined,
	{ after, data }: Extract<BuildUpdate, { type: 'detail' }>,
): BuildDetail | undefined {
	// On a permission change the server replays from zero. Never carry
	// privileged lines over to a reader who has lost job:read.
	if (
		previous?.canViewWorkflow &&
		data.canViewWorkflow &&
		(previous.outputRevision ?? 0) > (data.outputRevision ?? 0)
	)
		return previous
	if (after == null) return data
	if (
		!previous ||
		previous.run.id !== data.run.id ||
		(!previous.run.active && !previous.awaitingPublish) ||
		previous.canViewWorkflow !== data.canViewWorkflow
	)
		return previous
	const cursor = previous.events.at(-1)?.seq ?? 0
	if (after > cursor) return previous
	const events = data.events.filter((event) => event.seq > cursor)
	return {
		...(data.asOf < previous.asOf && data.run.active ? previous : data),
		events: events.length ? previous.events.concat(events) : previous.events,
	}
}

type Target = { orgSlug: string } & ({ id: string } | { filters: BuildFilters })

// Keep the subscription separate from the page read. Router refreshes and
// navigation must never wait for the next line of a quiet build.
export function useBuildStream(
	actorKey: string | null,
	target: Target,
	enabled: boolean,
) {
	const hydrated = useHydrated()
	const { orgSlug } = target
	const online = useSyncExternalStore(
		onlineManager.subscribe,
		() => onlineManager.isOnline(),
		() => true,
	)
	const stream = useQuery({
		// Switching keys aborts an old, half-open request immediately. A
		// reconnect resumes from the last event in the page cache.
		queryKey: ['build-stream', actorKey, target, online],
		meta: { actorKey },
		gcTime: 0,
		enabled: enabled && hydrated && online,
		throwOnError: isPageAccessError,
		retry: false,
		refetchInterval: (q) =>
			q.state.fetchStatus !== 'idle' ? false : q.state.error ? 2_000 : 100,
		queryFn: async ({ signal, client, queryKey }) => {
			const list = buildListQuery(actorKey, {
				orgSlug,
				...('filters' in target ? target.filters : {}),
			})
			const detail = buildDetailQuery(actorKey, {
				orgSlug,
				id: 'id' in target ? target.id : '',
			})
			const current = client.getQueryData(detail.queryKey)
			const history = client.getQueryData(list.queryKey)
			if (
				'id' in target
					? !(current?.run.active || current?.awaitingPublish)
					: !history
			)
				return false
			try {
				const response = await watchBuilds({
					data:
						'id' in target
							? {
									type: 'detail',
									orgSlug,
									id: target.id,
									after: current!.events.at(-1)?.seq ?? 0,
									withOutput: current!.canViewWorkflow,
									outputRevision: current!.outputRevision,
								}
							: {
									type: 'history',
									orgSlug,
									filters: target.filters,
									revision: history!.revision,
								},
					// The server renews after 20 seconds plus at most one quiet
					// read. Recover from a half-open connection even when fetch
					// never sees a disconnect.
					signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]),
				})
				for await (const update of buildUpdates(response)) {
					if (signal.aborted) return false
					if (
						update.type === 'detail' &&
						'id' in target &&
						update.data.run.id === target.id
					) {
						client.setQueryData(detail.queryKey, (old) =>
							mergeBuildUpdate(old, update),
						)
						if (!update.data.run.active && !update.data.awaitingPublish)
							void client.invalidateQueries({
								queryKey: ['page', actorKey, 'listBuilds', { orgSlug }],
							})
					} else if (update.type === 'history' && 'filters' in target) {
						client.setQueryData(list.queryKey, (old) =>
							old && old.asOf > update.data.asOf ? old : update.data,
						)
					}
					if (client.getQueryState(queryKey)?.error)
						client.setQueryData(queryKey, true)
				}
				return true
			} catch (error) {
				// A binding or permission may have changed while a response
				// was open. Re-check the page through its normal access guard.
				if (!signal.aborted)
					void client.invalidateQueries({
						queryKey: 'id' in target ? detail.queryKey : list.queryKey,
						exact: true,
					})
				throw error
			}
		},
	})
	return {
		isOffline: enabled && hydrated && !online,
		isError: stream.isError,
		refetch: stream.refetch,
	}
}
