import { expect, test } from 'vitest'
import {
	fieldErrorProps,
	invalidFieldsForMessage,
} from './form-error-fields.ts'

test('credential errors mark email and password; named errors mark that field', () => {
	expect(
		invalidFieldsForMessage('error', 'Invalid email or password.', [
			'email',
			'password',
		]),
	).toEqual(new Set(['email', 'password']))
	expect(
		invalidFieldsForMessage('error', 'Username is required.', [
			'email',
			'password',
		]),
	).toEqual(new Set(['username']))
	expect(
		invalidFieldsForMessage(
			'error',
			'Password must be at least 8 characters.',
			['email', 'password'],
		),
	).toEqual(new Set(['password']))
	expect(
		invalidFieldsForMessage('error', 'Email already registered.', [
			'email',
			'password',
		]),
	).toEqual(new Set(['email']))
	expect(
		invalidFieldsForMessage('idle', 'Invalid email or password.', []),
	).toEqual(new Set())
})

test('fieldErrorProps only attach when that field is invalid', () => {
	const invalid = new Set(['email'] as const)
	expect(fieldErrorProps('email', invalid, 'status')).toEqual({
		'aria-invalid': 'true',
		'aria-describedby': 'status',
	})
	expect(fieldErrorProps('password', invalid, 'status')).toEqual({})
})

test.each([
	'Please complete the human verification challenge.',
	'Human verification failed. Please try again.',
	'Complete the human check, then try again.',
])(
	'human check errors do not mark credential fields invalid: %s',
	(message) => {
		expect(
			invalidFieldsForMessage('error', message, ['email', 'password']),
		).toEqual(new Set())
	},
)
