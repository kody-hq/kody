import type { AppHotkey, Hotkey } from '@tanstack/react-hotkeys'

/** Shortcut contexts in the order the keyboard shortcuts dialog lists them. */
export const shortcutContexts = [
	{ id: 'media', title: 'Video and audio player' },
	{ id: 'comments', title: 'Comments' },
	{ id: 'files', title: 'Files and folders' },
	{ id: 'editor', title: 'Pages and text editor' },
	{ id: 'image', title: 'Images' },
	{ id: 'slides', title: 'Slides' },
	{ id: 'avatar', title: 'Profile photo editor' },
	{ id: 'chain', title: 'Reorder execution contexts' },
	{ id: 'table', title: 'Tables' },
	{ id: 'record', title: 'Manage a record' },
	{ id: 'command-menu', title: 'Search and commands menu' },
	{ id: 'desktop', title: 'Kody Desktop' },
] as const

export type ShortcutContextId = (typeof shortcutContexts)[number]['id']

export type ShortcutRow = {
	action: string
	keys: Array<NonNullable<AppHotkey['hotkey']>>
	/** Show the keys as first to last. */
	range: boolean
}
export type ShortcutSection = {
	id: ShortcutContextId
	title: string
	current: boolean
	rows: Array<ShortcutRow>
}

type StaticShortcut = {
	context: ShortcutContextId
	action: string
	keys: Array<Hotkey>
}

/**
 * Shortcuts that another keyboard layer owns: the Tiptap editor keymap, the
 * slide viewer frame, and the Kody Desktop menu. They are listed in the
 * dialog and stay registered where they run.
 */
const staticShortcuts: Array<StaticShortcut> = [
	{
		context: 'editor',
		action: 'Bold, italic, underline',
		keys: ['Mod+B', 'Mod+I', 'Mod+U'],
	},
	{ context: 'editor', action: 'Undo or redo', keys: ['Mod+Z', 'Mod+Shift+Z'] },
	{
		context: 'editor',
		action: 'Extend table selection',
		keys: [
			'Shift+ArrowLeft',
			'Shift+ArrowRight',
			'Shift+ArrowUp',
			'Shift+ArrowDown',
		],
	},
	{ context: 'editor', action: 'Line break in a table cell', keys: ['Enter'] },
	{
		context: 'slides',
		action: 'Previous or next slide',
		keys: ['ArrowLeft', 'ArrowRight'],
	},
	{ context: 'desktop', action: 'New window', keys: ['Mod+N'] },
	{ context: 'desktop', action: 'Back', keys: ['Mod+['] },
	{ context: 'desktop', action: 'Forward', keys: ['Mod+]'] },
	{ context: 'desktop', action: 'Home', keys: ['Mod+Shift+H'] },
	{ context: 'desktop', action: 'Copy page address', keys: ['Mod+Shift+C'] },
]

function rowsFor(hotkeys: Array<AppHotkey>): Array<ShortcutRow> {
	const rows = new Map<string, ShortcutRow>()
	for (const { hotkey, meta } of hotkeys) {
		if (!hotkey || !meta?.name) continue
		const action = meta.row ?? meta.name
		const row = rows.get(action) ?? { action, keys: [], range: false }
		row.keys.push(hotkey)
		row.range ||= Boolean(meta.range)
		rows.set(action, row)
	}
	return [...rows.values()]
}

/**
 * Groups the app hotkeys and the static catalog for the keyboard shortcuts
 * dialog: global rows, then one section per context with the page's current
 * contexts first. `available` drops contexts that cannot apply here, such as
 * Kody Desktop in a browser.
 */
export function groupShortcuts({
	hotkeys,
	current,
	available = () => true,
}: {
	hotkeys: Array<AppHotkey>
	current: ReadonlyArray<string>
	available?: (id: ShortcutContextId) => boolean
}): { global: Array<ShortcutRow>; sections: Array<ShortcutSection> } {
	const sections = shortcutContexts
		.filter(({ id }) => available(id))
		.map(({ id, title }) => ({
			id,
			title,
			current: current.includes(id),
			rows: [
				...rowsFor(hotkeys.filter((item) => item.scope === id)),
				...staticShortcuts
					.filter((item) => item.context === id)
					.map(({ action, keys }) => ({ action, keys, range: false })),
			],
		}))
		.filter((section) => section.rows.length > 0)
	return {
		global: rowsFor(
			hotkeys.filter((item) => !item.scope || item.scope === 'global'),
		),
		sections: [
			...sections.filter((section) => section.current),
			...sections.filter((section) => !section.current),
		],
	}
}
