import { useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import { workspaceLibraryPath } from '#universal/org-pages.ts'
import {
	commandHistorySnapshot,
	historyKeyFor,
	parseCommandHistory,
	readCommandHistory,
	saveCommandHistory,
	subscribeCommandHistory,
} from './commands/preferences.ts'
import type { CommandHistory } from './commands/model.ts'
import { workspaceLibraryQuery } from './workspace-library-query.ts'
import { useShellData } from './routes/__root.tsx'
import { useExternalInstanceSync } from './lib/primitives.ts'

const repoId = (slug: string, id: string) => 'repository:' + slug + ':' + id
const serverSnapshot = () => null

export function useWorkHistory(slug: string) {
	const key = historyKeyFor(useShellData().session?.username)
	const history = parseCommandHistory(
		useSyncExternalStore(
			subscribeCommandHistory,
			() => commandHistorySnapshot(key),
			serverSnapshot,
		),
	)
	return {
		history,
		visit: (id: string) => recordWorkVisit(key, slug, id),
		isPinned: (id: string) => Boolean(history[repoId(slug, id)]?.pinned),
		toggle: (id: string) => {
			const current = readCommandHistory(key)
			const name = repoId(slug, id)
			const usage = current[name] ?? { count: 0, lastUsed: 0 }
			saveCommandHistory(key, {
				...current,
				[name]: { ...usage, pinned: !usage.pinned },
			})
		},
	}
}

function recordWorkVisit(key: string, slug: string, id: string) {
	const current = readCommandHistory(key)
	const name = repoId(slug, id)
	const usage = current[name]
	saveCommandHistory(key, {
		...current,
		[name]: {
			...usage,
			count: (usage?.count ?? 0) + 1,
			lastUsed: Date.now(),
		},
	})
}

export function useWorkVisit(slug: string, id: string | undefined) {
	const key = historyKeyFor(useShellData().session?.username)
	useExternalInstanceSync(() => {
		if (id) recordWorkVisit(key, slug, id)
	}, [key, slug, id])
}

export function workspaceHistoryIds(history: CommandHistory, slug: string) {
	const prefix = repoId(slug, '')
	const entries = Object.entries(history)
		.filter(
			([id]) =>
				id.startsWith(prefix) &&
				id.length > prefix.length &&
				id.length <= prefix.length + 256,
		)
		.sort(([, a], [, b]) => b.lastUsed - a.lastUsed)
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
	showLibrary: boolean,
) {
	const { history } = useWorkHistory(slug ?? '')
	const { pinned, recent } = workspaceHistoryIds(history, slug ?? '')
	const packageSlugs = [...pinned.slice(0, 32), ...recent.slice(0, 12)].sort()
	const { data, isError } = useQuery({
		...workspaceLibraryQuery(actorKey, {
			slug: slug ?? '',
			...(showLibrary ? {} : { packageSlugs }),
		}),
		enabled: Boolean(slug && packageSlugs.length),
		refetchOnWindowFocus: true,
	})
	if (!slug || isError || !data) return []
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
		{ label: 'Pinned', items: links(pinned, 6) },
		{ label: 'Recent', items: links(recent, 3) },
	].filter((group) => group.items.length)
}
