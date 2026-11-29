import { expect, test } from 'vitest'
import { revealCurrentTab } from './reveal-current-tab.ts'

const loadedFonts = { ready: Promise.resolve() }

function tabRow(input: {
	clientWidth: number
	current?: { offsetLeft: number; offsetWidth: number }
}) {
	return {
		clientWidth: input.clientWidth,
		scrollLeft: 0,
		querySelector: () => (input.current ?? null) as never,
	}
}

test('scrolls an offscreen current tab into view', () => {
	const row = tabRow({
		clientWidth: 300,
		current: { offsetLeft: 380, offsetWidth: 80 },
	})
	revealCurrentTab(row, loadedFonts)
	expect(row.scrollLeft).toBe(200)
})

test('leaves the row alone when the current tab already fits', () => {
	const row = tabRow({
		clientWidth: 300,
		current: { offsetLeft: 100, offsetWidth: 80 },
	})
	revealCurrentTab(row, loadedFonts)
	expect(row.scrollLeft).toBe(0)
})

test('does nothing without a current tab', () => {
	const row = tabRow({ clientWidth: 300 })
	revealCurrentTab(row, loadedFonts)
	expect(row.scrollLeft).toBe(0)
})

test('measures again once web fonts have loaded and widened the tabs', async () => {
	const current = { offsetLeft: 380, offsetWidth: 80 }
	const row = tabRow({ clientWidth: 300, current })
	let fontsLoaded = () => {}
	const ready = new Promise<void>((resolve) => {
		fontsLoaded = resolve
	})
	revealCurrentTab(row, { ready })
	expect(row.scrollLeft).toBe(200)

	current.offsetLeft = 420
	current.offsetWidth = 100
	fontsLoaded()
	await ready
	expect(row.scrollLeft).toBe(270)
})
