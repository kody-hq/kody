import { useQuery } from '@tanstack/react-query'
import { workspaceLibraryPath } from '#universal/org-pages.ts'
import {
	historyKeyFor,
	comparePins,
	historyLimit,
	reorderPinnedCommands,
	useCommandHistory,
	updateCommandHistory,
} from './commands/preferences.ts'
import type { CommandHistory } from './commands/model.ts'
import {
	workspaceLibraryQuery,
	shortcutLimits,
} from './workspace-library-query.ts'
import { useShellData } from './routes/__root.tsx'
import { useExternalInstanceSync } from './lib/primitives.ts'

const repoId = (slug: string, id: string) => 'repository:' + slug + ':' + id

export function useWorkHistory(slug: string) {
	const key = historyKeyFor(useShellData().session?.username)
	const history = useCommandHistory(key)
	return {
		history,
		visit: (id: string) => updateCommandHistory(key, repoId(slug, id), 'visit'),
		isPinned: (id: string) => Boolean(history[repoId(slug, id)]?.pinned),
		toggle: (id: string) =>
			updateCommandHistory(key, repoId(slug, id), 'togglePin'),
		reorderPins: (ids: Array<string>) =>
			reorderPinnedCommands(
				key,
				ids.map((id) => repoId(slug, id)),
			),
	}
}

export function useWorkVisit(slug: string, id: string | undefined) {
	const key = historyKeyFor(useShellData().session?.username)
	useExternalInstanceSync(() => {
		if (id) void updateCommandHistory(key, repoId(slug, id), 'visit')
	}, [key, slug, id])
}

export function workspaceHistoryIds(history: CommandHistory, slug: string) {
	const prefix = repoId(slug, '')
	const entries = Object.entries(history).filter(
		([id]) => id.startsWith(prefix) && id.length > prefix.length,
	)
	const local = (id: string) => id.slice(prefix.length)
	// Pins keep the order the person chose; visits only reorder Recent.
	const pinned = entries
		.filter(([, usage]) => usage.pinned)
		.sort(comparePins)
		.slice(0, historyLimit)
		.map(([id]) => local(id))
	const recent = entries
		.filter(([, usage]) => !usage.pinned && usage.lastUsed > 0)
		.sort(([, a], [, b]) => b.lastUsed - a.lastUsed)
		.slice(0, historyLimit)
		.map(([id]) => local(id))
	return { pinned, recent }
}

/** Resolve shortcuts under the current actor and workspace before showing their names. */
export function useWorkspaceShortcuts(
	actorKey: string | null,
	slug: string | undefined,
	current: string | undefined,
	shortcutPath: string | null,
) {
	const { history, reorderPins } = useWorkHistory(slug ?? '')
	const { pinned, recent } = workspaceHistoryIds(history, slug ?? '')
	// Home and Library wait on their authorized page loader. Other pages keep
	// the rail mounted, so each new path needs its own access check.
	const candidates = new Set([...pinned, ...recent])
	const {
		data,
		isSuccess,
		isStale,
		isFetchedAfterMount,
		isPlaceholderData,
		fetchStatus,
	} = useQuery({
		...workspaceLibraryQuery(actorKey, {
			slug: slug ?? '',
			...(shortcutPath === null
				? {}
				: { shortcuts: { pinned, recent, pathname: shortcutPath } }),
		}),
		enabled: Boolean(slug && candidates.size),
		// Renew before expiry so a routine refresh keeps keyboard focus. Stop
		// showing the names after a minute even if the next read hangs.
		staleTime: 60_000,
		refetchInterval: (query) =>
			query.state.data?.items.some((item) => candidates.has(item.kodyId))
				? 45_000
				: false,
		// A navigation or visit changes this key. Keep the names the last check
		// allowed for this actor and workspace, within the same minute, so the
		// rail holds still while the new check runs instead of collapsing and
		// growing back.
		placeholderData: (previous, previousQuery) => {
			const [, previousActor, , previousInput] = previousQuery?.queryKey ?? []
			return previousQuery &&
				previousActor === actorKey &&
				previousInput?.slug === slug &&
				!previousQuery.isStaleByTime(60_000)
				? previous
				: undefined
		},
		...(shortcutPath === null
			? {}
			: { gcTime: 0, refetchOnMount: 'always' as const }),
	})
	if (
		!slug ||
		!isSuccess ||
		fetchStatus === 'paused' ||
		(isPlaceholderData
			? fetchStatus !== 'fetching'
			: isStale || (!isFetchedAfterMount && fetchStatus === 'fetching'))
	)
		return []
	const index = new Map(data.items.map((item) => [item.kodyId, item]))
	const links = (ids: Array<string>, limit: number) =>
		ids
			.filter((id) => index.has(id))
			.slice(0, limit)
			.map((id) => {
				const item = index.get(id)!
				return {
					href: workspaceLibraryPath(slug, id),
					label: item.name,
					mark: item,
					active: current === id,
					reorderKey: id,
				}
			})
	const shownPins = links(pinned, shortcutLimits.pinned)
	return [
		{
			label: 'Pinned',
			items: shownPins,
			// Pins the rail can't show (removed or beyond the limit) keep their
			// places; the shown ones trade the slots they hold.
			onReorder: (order: Array<string>) => {
				const slots = new Set(shownPins.map((item) => item.reorderKey))
				const next = order.values()
				void reorderPins(
					pinned.map((id) => (slots.has(id) ? next.next().value! : id)),
				)
			},
		},
		{ label: 'Recent', items: links(recent, shortcutLimits.recent) },
	].filter((group) => group.items.length)
}
