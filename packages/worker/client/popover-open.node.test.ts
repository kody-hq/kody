import { expect, test, vi } from 'vitest'
import { showPopoverPanel } from './popover-open.ts'

function fakePanel({
	open = false,
	showPopover = vi.fn(),
}: {
	open?: boolean
	showPopover?: () => void
} = {}) {
	return {
		matches: (selector: string) => selector === ':popover-open' && open,
		showPopover,
	} as unknown as HTMLElement
}

test('showPopoverPanel shows a closed panel and skips an open one', () => {
	const closed = fakePanel()
	showPopoverPanel(closed)
	expect(closed.showPopover).toHaveBeenCalledTimes(1)

	const open = fakePanel({ open: true })
	showPopoverPanel(open)
	expect(open.showPopover).not.toHaveBeenCalled()
})

test('showPopoverPanel ignores an already-showing InvalidStateError only', () => {
	const alreadyShowing = fakePanel({
		showPopover: () => {
			throw new DOMException('already showing', 'InvalidStateError')
		},
	})
	expect(() => showPopoverPanel(alreadyShowing)).not.toThrow()

	const broken = fakePanel({
		showPopover: () => {
			throw new Error('boom')
		},
	})
	expect(() => showPopoverPanel(broken)).toThrow('boom')
})

test('showPopoverPanel no-ops without the Popover API', () => {
	expect(() => showPopoverPanel(null)).not.toThrow()
	expect(() =>
		showPopoverPanel({ matches: () => false } as unknown as HTMLElement),
	).not.toThrow()
})
