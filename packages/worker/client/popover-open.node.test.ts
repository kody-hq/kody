import { expect, test, vi } from 'vitest'
import {
	dismissOpenPopoverPanel,
	isPopoverOpen,
	showPopoverPanel,
} from './popover-open.ts'

function fakePopoverElement(options: {
	open: boolean
	hasShowPopover?: boolean
	hasHidePopover?: boolean
	matchesThrows?: boolean
}) {
	const showPopover = vi.fn()
	const hidePopover = vi.fn()
	const element = {
		matches(selector: string) {
			if (options.matchesThrows) {
				throw new SyntaxError(`Unsupported selector: ${selector}`)
			}
			return selector === ':popover-open' && options.open
		},
		...(options.hasShowPopover === false ? {} : { showPopover }),
		...(options.hasHidePopover === false ? {} : { hidePopover }),
	} as unknown as HTMLElement
	return { element, showPopover, hidePopover }
}

test('isPopoverOpen reports open state and tolerates null or unsupported :popover-open', () => {
	expect(isPopoverOpen(null)).toBe(false)
	expect(isPopoverOpen(fakePopoverElement({ open: false }).element)).toBe(false)
	expect(isPopoverOpen(fakePopoverElement({ open: true }).element)).toBe(true)
	expect(
		isPopoverOpen(
			fakePopoverElement({ open: true, matchesThrows: true }).element,
		),
	).toBe(false)
})

test('showPopoverPanel shows a closed popover and no-ops when already open or unsupported', () => {
	expect(() => showPopoverPanel(null)).not.toThrow()

	const unsupported = fakePopoverElement({
		open: false,
		hasShowPopover: false,
	})
	expect(() => showPopoverPanel(unsupported.element)).not.toThrow()

	const closed = fakePopoverElement({ open: false })
	showPopoverPanel(closed.element)
	expect(closed.showPopover).toHaveBeenCalledTimes(1)

	const alreadyOpen = fakePopoverElement({ open: true })
	showPopoverPanel(alreadyOpen.element)
	expect(alreadyOpen.showPopover).not.toHaveBeenCalled()
})

test('dismissOpenPopoverPanel dismisses an open popover and no-ops when closed or unsupported', () => {
	expect(() => dismissOpenPopoverPanel(null)).not.toThrow()

	const unsupported = fakePopoverElement({
		open: true,
		hasHidePopover: false,
	})
	expect(() => dismissOpenPopoverPanel(unsupported.element)).not.toThrow()

	const closed = fakePopoverElement({ open: false })
	dismissOpenPopoverPanel(closed.element)
	expect(closed.hidePopover).not.toHaveBeenCalled()

	const open = fakePopoverElement({ open: true })
	dismissOpenPopoverPanel(open.element)
	expect(open.hidePopover).toHaveBeenCalledTimes(1)
})
