import type { AppLauncher } from './app-launch.ts'
import { hashKey, useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from './lib/primitives.ts'
import { workspaceLibraryPath } from '#universal/org-pages.ts'
import { workspaceAppKey } from '#universal/workspace-apps.ts'
import { useWorkHistory, workspaceHistoryIds } from './workspace-history.ts'
import { createPageQuery } from './page-query.ts'
import { loadWorkspaceLibrary } from '#start/server/org-management'

export type WorkspaceLibrary = Awaited<ReturnType<typeof loadWorkspaceLibrary>>
export type SavedWork = WorkspaceLibrary['items'][number]

const shortcutLimits = { pinned: 6, recent: 3 }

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
			if (pinBatch.includes(workspaceAppKey(item))) pins++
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

/** Resolve shortcuts under the current actor and workspace before showing their names. */
export function useWorkspaceShortcuts(
	actorKey: string | null,
	slug: string | undefined,
	current: string | undefined,
	shortcutPath: string | null,
	launcher: AppLauncher | null,
) {
	const { history, reorderPins } = useWorkHistory(slug ?? '')
	const { pinned, recent } = workspaceHistoryIds(history, slug ?? '')
	// Home and Library wait on their authorized page loader. Other pages keep
	// the rail mounted, so each new path needs its own access check.
	const candidates = new Set([...pinned, ...recent])
	const query = workspaceLibraryQuery(actorKey, {
		slug: slug ?? '',
		...(shortcutPath === null
			? {}
			: { shortcuts: { pinned, recent, pathname: shortcutPath } }),
	})
	const queryHash = hashKey(query.queryKey)
	const {
		data,
		dataUpdatedAt,
		isSuccess,
		isStale,
		isFetchedAfterMount,
		isPlaceholderData,
		fetchStatus,
	} = useQuery({
		...query,
		enabled: Boolean(slug && candidates.size),
		// Renew before expiry so a routine refresh keeps keyboard focus. Stop
		// showing the names after a minute even if the next read hangs.
		staleTime: 60_000,
		refetchInterval: (query) =>
			query.state.data?.items.some((item) =>
				candidates.has(workspaceAppKey(item)),
			)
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
	// The kept names expire a minute after the check that allowed them, even
	// when the next check is still pending.
	const checkedAt = useRef(0)
	const [expired, setExpired] = useState<string | null>(null)
	useExternalInstanceSync(() => {
		if (!isSuccess || isPlaceholderData) return
		checkedAt.current = dataUpdatedAt
		// A newer check restarts the deadline for every path.
		setExpired(null)
	}, [isSuccess, isPlaceholderData, dataUpdatedAt])
	useResourceLifetime(() => {
		if (!isPlaceholderData) return () => {}
		const timer = setTimeout(
			() => setExpired(queryHash),
			Math.max(0, checkedAt.current + 60_000 - Date.now()),
		)
		return () => clearTimeout(timer)
	}, [isPlaceholderData, queryHash])
	if (!slug || !isSuccess) return []
	const conceal =
		fetchStatus === 'paused' ||
		(isPlaceholderData
			? fetchStatus !== 'fetching' || expired === queryHash
			: isStale || (!isFetchedAfterMount && fetchStatus === 'fetching'))
	const index = new Map(data.items.map((item) => [workspaceAppKey(item), item]))
	const links = (ids: Array<string>, limit: number) =>
		ids
			.filter((id) => index.has(id))
			.slice(0, limit)
			.map((id) => {
				const item = index.get(id)!
				return {
					href:
						launcher && item.appHref
							? item.appHref
							: workspaceLibraryPath(slug, id),
					launch: item.appHref ? launcher?.link(item) : undefined,
					label: item.name,
					mark: item,
					active: current === id,
					reorderKey: id,
				}
			})
	const shownPins = links(pinned, shortcutLimits.pinned)
	const shownRecent = links(recent, shortcutLimits.recent)
	// Keep the authorized result's geometry through expiry, including when a
	// background tab misses the renewal. Only counts reach the rail until the
	// same actor and workspace have a fresh result.
	if (conceal) {
		return [
			{ label: 'Pinned', items: [], pendingRows: shownPins.length },
			{ label: 'Recent', items: [], pendingRows: shownRecent.length },
		].filter((group) => group.pendingRows)
	}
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
		{ label: 'Recent', items: shownRecent },
	].filter((group) => group.items.length)
}
