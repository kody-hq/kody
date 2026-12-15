import { expect, test, vi } from 'vitest'
import { lazyInitializer } from './lazy-initializer.ts'

test('initializes on first use and returns the same value on subsequent reads', () => {
	const initialize = vi.fn(() => ({}))
	const getValue = lazyInitializer(initialize)
	expect(initialize).not.toHaveBeenCalled()

	const value = getValue()
	expect(getValue()).toBe(value)
	expect(initialize).toHaveBeenCalledTimes(1)
})
