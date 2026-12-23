import { createPageQuery } from './page-query.ts'
import { loadWorkspaceLibrary } from '#start/server/org-management'

export type WorkspaceLibrary = Awaited<ReturnType<typeof loadWorkspaceLibrary>>
export type SavedWork = WorkspaceLibrary['items'][number]

export const shortcutLimits = { pinned: 6, recent: 3 }

type LibraryInput = {
	slug: string
	shortcuts?: { pinned: Array<string>; recent: Array<string>; pathname: string }
}

async function readLibrary({
	data,
	signal,
}: {
	data: LibraryInput
	signal: AbortSignal
}): Promise<WorkspaceLibrary> {
	const { slug, shortcuts } = data
	if (!shortcuts) return loadWorkspaceLibrary({ data: { slug }, signal })

	// Resolve only enough current, accessible work to fill each section. A deleted
	// or revoked package can leave an entire batch empty.
	const pinned = shortcuts.pinned.slice()
	const recent = shortcuts.recent.slice()
	const items: Array<SavedWork> = []
	let pins = 0
	let visits = 0
	for (;;) {
		const pinBatch = pins < shortcutLimits.pinned ? pinned.splice(0, 32) : []
		const recentBatch =
			visits < shortcutLimits.recent ? recent.splice(0, 12) : []
		const page = await loadWorkspaceLibrary({
			data: { slug, packageSlugs: [...pinBatch, ...recentBatch] },
			signal,
		})
		for (const item of page.items) {
			if (pinBatch.includes(item.kodyId)) pins++
			else visits++
			items.push(item)
		}
		if (
			(pins >= shortcutLimits.pinned || !pinned.length) &&
			(visits >= shortcutLimits.recent || !recent.length)
		) {
			return { ...page, items }
		}
	}
}

export const workspaceLibraryQuery = createPageQuery(
	'loadWorkspaceLibrary',
	readLibrary,
	{ freshAuthorization: true, staleTime: 10_000 },
)
