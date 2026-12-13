import { expect, test } from 'vitest'
import { placePageCaretLabel } from './workspace-page-caret-placement.ts'

const viewport = { width: 400, height: 300 }
const label = { width: 80, height: 20 }

test('places the remote Page name above the caret and clamps it to the viewport edges', () => {
	expect(
		placePageCaretLabel(
			{ left: 390, top: 70, bottom: 85 },
			label,
			viewport,
			[],
		),
	).toEqual({ ...label, left: 320, top: 50 })
	expect(
		placePageCaretLabel(
			{ left: 1, top: 285, bottom: 300 },
			label,
			viewport,
			[],
		),
	).toEqual({ ...label, left: 0, top: 265 })
})

test('flips the remote Page name below the caret when there is no space above', () => {
	expect(
		placePageCaretLabel({ left: 20, top: 10, bottom: 25 }, label, viewport, []),
	).toEqual({ ...label, left: 18, top: 25 })
})

test('stacked names clear the full labeled line, including its leading', () => {
	const line = { left: 40, top: 40, bottom: 78 }
	const first = placePageCaretLabel(line, label, viewport, [])
	const second = placePageCaretLabel(line, label, viewport, [first])
	expect(first.top + first.height).toBeLessThanOrEqual(line.top)
	expect(second.top).toBeGreaterThanOrEqual(line.bottom)
})

test('separates nearby remote Page names without moving a name in a different column', () => {
	const caret = { left: 40, top: 70, bottom: 85 }
	const first = placePageCaretLabel(caret, label, viewport, [])
	const second = placePageCaretLabel(caret, label, viewport, [first])
	const third = placePageCaretLabel(caret, label, viewport, [first, second])
	const fourth = placePageCaretLabel(caret, label, viewport, [
		first,
		second,
		third,
	])
	expect([first.top, second.top, third.top, fourth.top]).toEqual([
		50, 85, 28, 107,
	])
	expect(
		placePageCaretLabel({ ...caret, left: 200 }, label, viewport, [
			first,
			second,
		]),
	).toEqual({ ...label, left: 198, top: 50 })
})
