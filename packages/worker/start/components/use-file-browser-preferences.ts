import { useSyncExternalStore } from 'react'
import {
	clampFileColumnWidth,
	fileColumnWidth,
	parseSidebarPreferences,
	type SidebarPreferences,
} from '#universal/sidebar-preferences.ts'
import {
	saveSidebarPreferences,
	useSidebarPreferences,
} from './sidebar-preferences.tsx'

type Preferences = NonNullable<SidebarPreferences['files']>
const defaults: Preferences = {
	view: 'columns',
	thumbnailSize: 132,
	columnWidth: fileColumnWidth.reset,
}
const viewKey = 'kody.files.view',
	sizeKey = 'kody.files.thumbnailSize',
	columnKey = 'kody.files.columnWidth'
const listeners = new Set<() => void>()
let snapshot: Preferences | undefined
let storageAvailable = true
function read(): Preferences {
	if (!storageAvailable) return snapshot ?? defaults
	try {
		const fallback = parseSidebarPreferences(document.cookie).files ?? defaults
		const saved = localStorage.getItem(viewKey),
			size = Number(localStorage.getItem(sizeKey)),
			column = localStorage.getItem(columnKey)
		const view =
			saved === 'columns' ||
			saved === 'icons' ||
			saved === 'list' ||
			saved === 'gallery'
				? saved
				: fallback.view
		const thumbnailSize =
			Number.isFinite(size) && size >= 84 && size <= 220
				? size
				: fallback.thumbnailSize
		const columnWidth =
			column === null
				? fallback.columnWidth
				: clampFileColumnWidth(Number(column))
		if (
			!snapshot ||
			snapshot.view !== view ||
			snapshot.thumbnailSize !== thumbnailSize ||
			snapshot.columnWidth !== columnWidth
		)
			snapshot = { view, thumbnailSize, columnWidth }
	} catch {
		storageAvailable = false
	}
	return (snapshot ??= defaults)
}
function subscribe(listener: () => void) {
	listeners.add(listener)
	saveSidebarPreferences({ files: read() })
	const storage = (event: StorageEvent) => {
		if (
			event.key === null ||
			event.key === viewKey ||
			event.key === sizeKey ||
			event.key === columnKey
		) {
			saveSidebarPreferences({ files: read() })
			listener()
		}
	}
	window.addEventListener('storage', storage)
	return () => {
		listeners.delete(listener)
		window.removeEventListener('storage', storage)
	}
}
function update(patch: Partial<Preferences>) {
	snapshot = { ...read(), ...patch }
	try {
		localStorage.setItem(viewKey, snapshot.view)
		localStorage.setItem(sizeKey, String(snapshot.thumbnailSize))
		localStorage.setItem(columnKey, String(snapshot.columnWidth))
	} catch {
		storageAvailable = false
	}
	saveSidebarPreferences({ files: snapshot })
	for (const listener of listeners) listener()
}
export function useFileBrowserPreferences() {
	const initial = useSidebarPreferences()
	// No cookie means an older local-storage preference may still need migration.
	// Render a neutral pending state rather than briefly showing the wrong view.
	const preferences = useSyncExternalStore(
		subscribe,
		read,
		() => initial.files ?? null,
	)
	return {
		ready: preferences !== null,
		view: preferences?.view ?? defaults.view,
		thumbnailSize: preferences?.thumbnailSize ?? defaults.thumbnailSize,
		changeView: (view: Preferences['view']) => update({ view }),
		columnWidth: preferences?.columnWidth ?? defaults.columnWidth,
		resizeThumbnails: (thumbnailSize: number) => update({ thumbnailSize }),
		resizeColumns: (columnWidth: number) => update({ columnWidth }),
	}
}
