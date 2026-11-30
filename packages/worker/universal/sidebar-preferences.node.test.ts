import { expect, test } from 'vitest'
import { cookieName, parseSidebarPreferences } from './sidebar-preferences.ts'

const cookie = (files: unknown) =>
	`${cookieName}=${encodeURIComponent(JSON.stringify({ files }))}`

test('file column width defaults, clamps, and survives the cookie', () => {
	const width = (columnWidth: unknown) =>
		parseSidebarPreferences(cookie({ view: 'columns', columnWidth })).files
			?.columnWidth
	expect(width(undefined)).toBe(220)
	expect(width('wide')).toBe(220)
	expect(width(300)).toBe(300)
	expect(width(40)).toBe(180)
	expect(width(9000)).toBe(480)
})

test('file column widths clamp per column and drop non-lists', () => {
	const widths = (columnWidths: unknown) =>
		parseSidebarPreferences(cookie({ view: 'columns', columnWidths })).files
			?.columnWidths
	expect(widths(undefined)).toEqual([])
	expect(widths('wide')).toEqual([])
	expect(widths([300, 40, 9000, 'x'])).toEqual([300, 180, 480, 220])
	expect(widths(Array.from({ length: 40 }, () => 250))).toHaveLength(16)
})
