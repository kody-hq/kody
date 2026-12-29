import {
	historyKeyFor,
	comparePins,
	historyLimit,
	reorderPinnedCommands,
	useCommandHistory,
	updateCommandHistory,
} from './commands/preferences.ts'
import type { CommandHistory } from './commands/model.ts'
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
