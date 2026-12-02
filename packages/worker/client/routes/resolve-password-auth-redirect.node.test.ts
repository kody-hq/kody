import { expect, test } from 'vitest'
import { resolvePasswordAuthRedirect } from './resolve-password-auth-redirect.ts'

test('a sign-in for a restorable deleted account lands on the restore page', () => {
	expect(
		resolvePasswordAuthRedirect({
			mode: 'login',
			accountRestoreRequired: true,
			requiresTwoFactor: true,
			redirectTo: '/account/packages',
		}),
	).toBe('/restore-account')
})

test('an ordinary sign-in keeps its destination', () => {
	expect(
		resolvePasswordAuthRedirect({
			mode: 'login',
			redirectTo: '/account/packages',
		}),
	).toBe('/account/packages')
})
