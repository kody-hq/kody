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
