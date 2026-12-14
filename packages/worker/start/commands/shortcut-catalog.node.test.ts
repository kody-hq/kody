import { expect, test } from 'vitest'
import type { AppHotkey } from '@tanstack/react-hotkeys'
import { appHotkeys } from './hotkeys.ts'
import { groupShortcuts, shortcutContexts } from './shortcut-catalog.ts'

const hotkeys = Object.values(appHotkeys) as Array<AppHotkey>

test('the dialog lists every registered shortcut under its own context or globally', () => {
	const { global, sections } = groupShortcuts({ hotkeys, current: [] })
	expect(sections.map((section) => section.id)).toEqual(
		shortcutContexts.map((context) => context.id),
	)
	expect(sections.every((section) => !section.current)).toBe(true)
	for (const { id, scope, hotkey, meta } of hotkeys) {
		const rows = scope
			? sections.find((section) => section.id === scope)?.rows
			: global
		expect({ [id]: meta?.name }).toEqual({ [id]: expect.stringMatching(/\S/) })
		expect(rows).toBeDefined()
		if (hotkey)
			expect(rows).toContainEqual(
				expect.objectContaining({
					action: meta?.row ?? meta?.name,
					keys: expect.arrayContaining([hotkey]),
				}),
			)
	}
	expect(
		sections.find((section) => section.id === 'editor')?.rows,
	).toContainEqual(
		expect.objectContaining({ keys: ['Mod+B', 'Mod+I', 'Mod+U'] }),
	)
	expect(
		sections.find((section) => section.id === 'slides')?.rows,
	).toContainEqual(
		expect.objectContaining({ keys: ['ArrowLeft', 'ArrowRight'] }),
	)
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
