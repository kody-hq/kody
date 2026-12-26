import { useSyncExternalStore } from 'react'
import {
	clampFileColumnWidth,
	fileColumnWidth,
	fileColumnDepth,
	parseFileColumnWidths,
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
	columnWidths: [],
}
const viewKey = 'kody.files.view',
	chosenKey = 'kody.files.viewChosen',
	sizeKey = 'kody.files.thumbnailSize',
	columnKey = 'kody.files.columnWidth',
	columnsKey = 'kody.files.columnWidths'
const listeners = new Set<() => void>()
let snapshot: Preferences | undefined
let storageAvailable = true
function read(): Preferences {
	if (!storageAvailable) return snapshot ?? defaults
	try {
		const fallback = parseSidebarPreferences(document.cookie).files ?? defaults
		const saved = localStorage.getItem(viewKey),
			size = Number(localStorage.getItem(sizeKey)),
			column = localStorage.getItem(columnKey),
			columns = localStorage.getItem(columnsKey)
		const view =
			saved === 'columns' ||
			saved === 'icons' ||
			saved === 'list' ||
			saved === 'gallery'
				? saved
				: fallback.view
		const viewChosen =
			localStorage.getItem(chosenKey) === '1' || fallback.viewChosen === true
		const thumbnailSize =
			Number.isFinite(size) && size >= 84 && size <= 220
				? size
				: fallback.thumbnailSize
		const columnWidth =
			column === null
				? fallback.columnWidth
				: clampFileColumnWidth(Number(column))
		const stored =
			columns === null ? fallback.columnWidths : parseColumns(columns)
		// Only the first columns persist. Deeper ones keep their width for the visit.
		const columnWidths =
			snapshot &&
			snapshot.columnWidths.slice(0, fileColumnDepth).join() === stored.join()
				? snapshot.columnWidths
				: stored
		if (
			!snapshot ||
			snapshot.view !== view ||
			!!snapshot.viewChosen !== viewChosen ||
			snapshot.thumbnailSize !== thumbnailSize ||
			snapshot.columnWidth !== columnWidth ||
			snapshot.columnWidths !== columnWidths
		)
			snapshot = {
				view,
				...(viewChosen ? { viewChosen } : {}),
				thumbnailSize,
				columnWidth,
				columnWidths,
			}
	} catch {
		storageAvailable = false
	}
	return (snapshot ??= defaults)
}
function parseColumns(value: string) {
	try {
		return parseFileColumnWidths(JSON.parse(value))
	} catch {
		return []
	}
}
function subscribe(listener: () => void) {
	listeners.add(listener)
	saveSidebarPreferences({ files: read() })
	const storage = (event: StorageEvent) => {
		if (
			event.key === null ||
			event.key === viewKey ||
			event.key === chosenKey ||
			event.key === sizeKey ||
			event.key === columnKey ||
			event.key === columnsKey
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
		if (snapshot.viewChosen) localStorage.setItem(chosenKey, '1')
		localStorage.setItem(sizeKey, String(snapshot.thumbnailSize))
		localStorage.setItem(columnKey, String(snapshot.columnWidth))
		localStorage.setItem(columnsKey, JSON.stringify(snapshot.columnWidths))
	} catch {
		storageAvailable = false
	}
	saveSidebarPreferences({ files: snapshot })
	for (const listener of listeners) listener()
}
export function workspaceBrowserSelection(
	view: Preferences['view'],
	directoryId: string | undefined,
	finderActive: string | undefined,
) {
	const galleryActiveId = finderActive === 'root' ? undefined : finderActive
	const columnRootId =
		finderActive === 'root' ? undefined : (finderActive ?? directoryId)
	return {
		columnRootId,
		galleryActiveId,
		selectedId:
			view === 'columns'
				? columnRootId
				: view === 'gallery'
					? (galleryActiveId ?? directoryId)
					: directoryId,
	}
}
const narrowScreen = '(max-width: 600px)'
function subscribeNarrow(listener: () => void) {
	const media = matchMedia(narrowScreen)
	media.addEventListener('change', listener)
	return () => media.removeEventListener('change', listener)
}
const isNarrow = () => matchMedia(narrowScreen).matches
/**
 * Two half-width columns clip every name on a phone, so a phone shows the
 * Detailed list until someone picks a view. Any view other than the default
 * was picked by hand, with or without the `viewChosen` mark.
 */
function shownView(preferences: Preferences, narrow: boolean) {
	return narrow && !preferences.viewChosen && preferences.view === 'columns'
		? 'list'
		: preferences.view
}
export function useFileBrowserPreferences(initial?: SidebarPreferences) {
	const sidebar = useSidebarPreferences()
	// The server knows the last width from the cookie, so its first render
	// already matches a phone.
	const narrow = useSyncExternalStore(
		subscribeNarrow,
		isNarrow,
		() => (initial ?? sidebar).viewport <= 600,
	)
	// No cookie means an older local-storage preference may still need migration.
	// Render a neutral pending state rather than briefly showing the wrong view.
	const preferences = useSyncExternalStore(
		subscribe,
		read,
		() => (initial ?? sidebar).files ?? null,
	)
	return {
		ready: preferences !== null,
		view: shownView(preferences ?? defaults, narrow),
		thumbnailSize: preferences?.thumbnailSize ?? defaults.thumbnailSize,
		changeView: (view: Preferences['view']) =>
			update({ view, viewChosen: true }),
		columnWidth: preferences?.columnWidth ?? defaults.columnWidth,
		columnWidths: preferences?.columnWidths ?? defaults.columnWidths,
		resizeThumbnails: (thumbnailSize: number) => update({ thumbnailSize }),
		// One column keeps its own width. Earlier columns keep the width they show.
		resizeColumn: (index: number, width: number) => {
			const { columnWidth, columnWidths } = read()
			update({
				columnWidths: Array.from(
					{ length: Math.max(columnWidths.length, index + 1) },
					(_, i) => (i === index ? width : (columnWidths[i] ?? columnWidth)),
				),
			})
		},
		// Option-drag: every column, and every new column, takes this width.
		resizeAllColumns: (columnWidth: number) =>
			update({ columnWidth, columnWidths: [] }),
	}
}
