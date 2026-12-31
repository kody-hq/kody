import {
	onlineManager,
	useQuery,
	type QueryClient,
} from '@tanstack/react-query'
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

type DetailFrame = Extract<BuildUpdate, { type: 'detail' }>

export function mergeBuildUpdate(
	previous: BuildDetail | undefined,
	{ after, data }: DetailFrame,
	openedWithOutput: boolean,
): BuildDetail | undefined {
	// Only a subscription opened against the current permission can replace
	// a snapshot. Even a full replay may have come from a revoked connection.
	if (
		!previous ||
		previous.run.id !== data.run.id ||
		previous.canViewWorkflow !== openedWithOutput
	)
		return previous
	const revision = previous.outputRevision ?? 0
	const next = data.outputRevision ?? 0
	if (previous.canViewWorkflow && data.canViewWorkflow && next < revision)
		return previous
	if (after == null) return data
	if (
		next !== revision ||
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

// The page query and the stream have independent requests. Cancel an older
// read before publishing a full permission or redaction reset to the cache.
export function applyBuildFrame(
	client: QueryClient,
	queryKey: ReturnType<typeof buildDetailQuery>['queryKey'],
	openedWithOutput: boolean,
	frame: DetailFrame,
) {
	const previous = client.getQueryData(queryKey)
	const merged = mergeBuildUpdate(previous, frame, openedWithOutput)
	if (!merged || !previous || merged === previous) return false
	if (
		frame.after == null &&
		(merged.canViewWorkflow !== previous.canViewWorkflow ||
			merged.outputRevision !== previous.outputRevision)
	) {
		// Query cancels the retryer synchronously, including for transports
		// that ignore the abort signal. Revert before setting the new data.
		void client.cancelQueries({ queryKey, exact: true })
	}
	client.setQueryData(queryKey, merged)
	return true
}

type Target = { orgSlug: string } & (
	| { id: string; withOutput: boolean }
	| { filters: BuildFilters }
)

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
		// The key includes log access. A page read that changes permissions
		// aborts the old subscription even if the stream is quiet.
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
					? !(current?.run.active || current?.awaitingPublish) ||
						current.canViewWorkflow !== target.withOutput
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
									withOutput: target.withOutput,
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
						if (
							!applyBuildFrame(
								client,
								detail.queryKey,
								target.withOutput,
								update,
							)
						)
							return false
						if (!update.data.run.active && !update.data.awaitingPublish)
							void client.invalidateQueries({
								queryKey: ['page', actorKey, 'listBuilds', { orgSlug }],
							})
						if (update.data.canViewWorkflow !== target.withOutput) return true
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
