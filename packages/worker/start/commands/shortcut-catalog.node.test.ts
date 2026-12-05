import { expect, test } from 'vitest'
import type { AppHotkey } from '@tanstack/react-hotkeys'
import { appHotkeys } from './hotkeys.ts'
import { groupShortcuts, shortcutContexts } from './shortcut-catalog.ts'

const hotkeys = Object.values(appHotkeys) as Array<AppHotkey>

test('global shortcuts are listed apart from every context', () => {
	const { global, sections } = groupShortcuts({ hotkeys, current: [] })
	expect(global.map((row) => row.action)).toEqual([
		'Search and commands',
		'Keyboard shortcuts',
		'Search',
		'Go to overview',
		'Go to repositories',
		'Go to jobs',
		'Go to credentials',
		'Go to memories',
		'Go to activity',
		'Go to waiting',
		'Go to account settings',
		'Go to documentation',
	])
	expect(sections.map((section) => section.id)).toEqual(
		shortcutContexts.map((context) => context.id),
	)
	expect(sections.every((section) => !section.current)).toBe(true)
})

test('current contexts come first and keep the catalog order', () => {
	const { sections } = groupShortcuts({
		hotkeys,
		current: ['shortcuts-dialog', 'comments', 'media'],
	})
	expect(
		sections.map((section) => [section.id, section.current]).slice(0, 4),
	).toEqual([
		['media', true],
		['comments', true],
		['files', false],
		['editor', false],
	])
})

test('shortcuts that share a row are listed together', () => {
	const { sections } = groupShortcuts({ hotkeys, current: [] })
	const media = sections.find((section) => section.id === 'media')!
	expect(
		media.rows.find((row) => row.action === 'Play or pause')?.keys,
	).toEqual(['K', 'Space'])
	const seek = media.rows.find((row) => row.range)!
	expect(seek.action).toBe('Jump to 0% through 90%')
	expect(seek.keys).toHaveLength(10)
})

test('contexts list the shortcuts another keyboard layer owns', () => {
	const { sections } = groupShortcuts({ hotkeys, current: [] })
	const editor = sections.find((section) => section.id === 'editor')!
	expect(editor.rows.map((row) => row.action)).toEqual([
		'Save',
		'Comment on selection',
		'Bold, italic, underline',
		'Undo or redo',
		'Extend table selection',
		'Line break in a table cell',
	])
	expect(sections.find((section) => section.id === 'slides')?.rows).toEqual([
		{
			action: 'Previous or next slide',
			keys: ['ArrowLeft', 'ArrowRight'],
			range: false,
		},
	])
})

test('unbound shortcuts and unavailable contexts are left out', () => {
	const { global, sections } = groupShortcuts({
		hotkeys: hotkeys.map((item) =>
			item.id === 'nav.docs' ? { ...item, hotkey: null } : item,
		),
		current: [],
		available: (id) => id !== 'desktop',
	})
	expect(global.map((row) => row.action)).not.toContain('Go to documentation')
	expect(sections.map((section) => section.id)).not.toContain('desktop')
})

test('every app hotkey belongs to the global list or a known context', () => {
	const ids = new Set<string>(shortcutContexts.map((context) => context.id))
	expect(hotkeys.filter((item) => !item.meta?.name)).toEqual([])
	expect(hotkeys.filter((item) => item.scope && !ids.has(item.scope))).toEqual(
		[],
	)
})
