import { expect, test } from 'vitest'
import { shouldOpenOnEnter } from './should-open-on-enter.ts'

function control(tagName: string, type?: string) {
	return {
		tagName,
		getAttribute(name: string) {
			return name === 'type' ? (type ?? null) : null
		},
		closest() {
			return this
		},
	} as unknown as EventTarget
}

test('Enter opens from the search field and the Open submit button', () => {
	expect(shouldOpenOnEnter(null)).toBe(true)
	expect(
		shouldOpenOnEnter({
			closest() {
				return null
			},
		} as unknown as EventTarget),
	).toBe(true)
	expect(shouldOpenOnEnter(control('BUTTON', 'submit'))).toBe(true)
})

test('Enter leaves Actions, Favorites, Close, and the workspace select alone', () => {
	expect(shouldOpenOnEnter(control('BUTTON', 'button'))).toBe(false)
	expect(shouldOpenOnEnter(control('SELECT'))).toBe(false)
	expect(shouldOpenOnEnter(control('TEXTAREA'))).toBe(false)
})
