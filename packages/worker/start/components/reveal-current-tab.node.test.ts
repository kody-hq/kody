import { expect, test } from 'vitest'
import { revealCurrentTab } from './reveal-current-tab.ts'

function tabRow(input: {
	clientWidth: number
	current?: { offsetLeft: number; offsetWidth: number }
}) {
	const tab = { ...input.current }
	return {
		clientWidth: input.clientWidth,
		scrollLeft: 0,
		children: input.current ? [tab] : [],
		querySelector: () => (input.current ?? null) as never,
	} as unknown as HTMLElement
}

const ignoreResize = () => () => {}

test('scrolls an offscreen current tab into view', () => {
	const row = tabRow({
		clientWidth: 300,
		current: { offsetLeft: 380, offsetWidth: 80 },
	})
	revealCurrentTab(row, ignoreResize)
	expect(row.scrollLeft).toBe(200)
})

test('leaves the row alone when the current tab already fits', () => {
	const row = tabRow({
		clientWidth: 300,
		current: { offsetLeft: 100, offsetWidth: 80 },
	})
	revealCurrentTab(row, ignoreResize)
	expect(row.scrollLeft).toBe(0)
})

test('does nothing without a current tab', () => {
	const row = tabRow({ clientWidth: 300 })
	revealCurrentTab(row, ignoreResize)
	expect(row.scrollLeft).toBe(0)
})

test('measures again whenever the row or a tab resizes, such as when web fonts swap in late', () => {
	const current = { offsetLeft: 380, offsetWidth: 80 }
	const row = tabRow({ clientWidth: 300, current })
	let resized = () => {}
	let stopped = false
	let observed: ReadonlyArray<Element> = []
	const stop = revealCurrentTab(row, (targets, onResize) => {
		observed = targets
		resized = onResize
		return () => {
			stopped = true
		}
	})
	expect(row.scrollLeft).toBe(200)
	expect(observed).toEqual([row, ...Array.from(row.children)])

	current.offsetLeft = 420
	current.offsetWidth = 100
	resized()
	expect(row.scrollLeft).toBe(270)

	stop?.()
	expect(stopped).toBe(true)
})
