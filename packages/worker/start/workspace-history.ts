import { useQuery } from '@tanstack/react-query'
import { workspaceLibraryPath } from '#universal/org-pages.ts'
import {
	historyKeyFor,
	historyLimit,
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
	const entries = Object.entries(history)
		.filter(([id]) => id.startsWith(prefix) && id.length > prefix.length)
		.sort(([, a], [, b]) => b.lastUsed - a.lastUsed)
		.slice(0, historyLimit)
	const ids = (pinned: boolean) =>
		entries
			.filter(([, usage]) =>
				pinned ? usage.pinned : !usage.pinned && usage.lastUsed > 0,
			)
			.map(([id]) => id.slice(prefix.length))
	return { pinned: ids(true), recent: ids(false) }
}

/** Resolve shortcuts under the current actor and workspace before showing their names. */
export function useWorkspaceShortcuts(
	actorKey: string | null,
	slug: string | undefined,
	current: string | undefined,
	shortcutPath: string | null,
) {
	const { history } = useWorkHistory(slug ?? '')
	const { pinned, recent } = workspaceHistoryIds(history, slug ?? '')
	// Home and Library wait on their authorized page loader. Other pages keep
	// the rail mounted, so each new path needs its own access check.
	const candidates = new Set([...pinned, ...recent])
	const { data, isSuccess, isStale, isFetchedAfterMount, fetchStatus } =
		useQuery({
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
			...(shortcutPath === null
				? {}
				: { gcTime: 0, refetchOnMount: 'always' as const }),
		})
	if (
		!slug ||
		!isSuccess ||
		isStale ||
		fetchStatus === 'paused' ||
		(!isFetchedAfterMount && fetchStatus === 'fetching')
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
				}
			})
	return [
		{ label: 'Pinned', items: links(pinned, shortcutLimits.pinned) },
		{ label: 'Recent', items: links(recent, shortcutLimits.recent) },
	].filter((group) => group.items.length)
}
