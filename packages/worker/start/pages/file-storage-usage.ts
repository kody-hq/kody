import { useEffectEvent, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { z } from 'zod'
import { readFilesStorageUsage } from '#start/server/files'
import type { fileStorageUsageSchema } from '#universal/file-storage.ts'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../lib/primitives.ts'

/**
 * An edit counts toward storage once its room checkpoints it, about five
 * seconds later. A read sooner than this after the last edit can miss it.
 */
const settleMs = 10_000

/**
 * Turns a stream of edits into at most one read per settle window, always
 * ending with one read after the last edit has settled. Idle and hidden pages
 * read nothing; a hidden page catches up when it is shown again.
 */
export function createSettledRefresh({
	document,
	refresh,
}: {
	document: EventTarget & { readonly visibilityState: string }
	refresh: () => void
}) {
	let timer: ReturnType<typeof setTimeout> | undefined
	let editedSinceArmed = false
	let missedWhileHidden = false
	function arm() {
		editedSinceArmed = false
		timer = setTimeout(() => {
			timer = undefined
			if (document.visibilityState === 'visible') read()
			else missedWhileHidden = true
		}, settleMs)
	}
	function read() {
		refresh()
		if (editedSinceArmed) arm()
	}
	function onVisibilityChange() {
		if (!missedWhileHidden || document.visibilityState !== 'visible') return
		missedWhileHidden = false
		read()
	}
	document.addEventListener('visibilitychange', onVisibilityChange)
	return {
		edited() {
			if (timer === undefined && !missedWhileHidden) arm()
			else editedSinceArmed = true
		},
		stop() {
			clearTimeout(timer)
			document.removeEventListener('visibilitychange', onVisibilityChange)
		},
	}
}

/** The storage meter's numbers: seeded by the page read, refreshed after edits. */
export function useFileStorageUsage({
	actorKey,
	orgSlug,
	loaded,
}: {
	actorKey: string | null
	orgSlug: string
	loaded: z.infer<typeof fileStorageUsageSchema>
}) {
	const queryClient = useQueryClient()
	const { data: usage, refetch } = useQuery({
		queryKey: ['file-storage-usage', actorKey, orgSlug],
		queryFn: ({ signal }) =>
			readFilesStorageUsage({ data: { orgSlug }, signal }),
		initialData: loaded,
		enabled: false,
		meta: { actorKey },
	})
	useExternalInstanceSync(() => {
		queryClient.setQueryData(['file-storage-usage', actorKey, orgSlug], loaded)
	}, [queryClient, actorKey, orgSlug, loaded])
	const settled = useRef<ReturnType<typeof createSettledRefresh>>(undefined)
	const refresh = useEffectEvent(() => void refetch())
	useResourceLifetime(() => {
		const current = createSettledRefresh({ document, refresh })
		settled.current = current
		return current.stop
	}, [])
	return { usage, refreshAfterEdit: () => settled.current?.edited() }
}
