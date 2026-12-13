import { expect, test } from 'vitest'
import {
	interpretAccountProfileSave,
	readApiErrorMessage,
} from './account-profile-save.ts'

test('distinguishes failed, unchanged and saved profile submissions', () => {
	for (const [profileFieldsChanged, responseOk, payload, expected] of [
		[
			true,
			false,
			{ ok: false, error: 'Bio is too long.' },
			{ status: 'error', message: 'Bio is too long.' },
		],
		[true, true, null, { status: 'error', message: 'Unable to save profile.' }],
		[false, true, { ok: true }, { status: 'noop' }],
		[true, true, { ok: true }, { status: 'saved', message: 'Profile saved.' }],
	] as const) {
		expect(
			interpretAccountProfileSave({
				profileFieldsChanged,
				responseOk,
				payload,
			}),
		).toEqual(expected)
	}
})

test('readApiErrorMessage accepts string or nested envelope errors', () => {
	expect(readApiErrorMessage({ error: '`jklotz` is taken.' }, 'fallback')).toBe(
		'`jklotz` is taken.',
	)
	expect(
		readApiErrorMessage(
			{ error: { code: 'account_deleting', message: 'Writes are disabled.' } },
			'fallback',
		),
	).toBe('Writes are disabled.')
	expect(readApiErrorMessage(null, 'Unable to save profile.')).toBe(
		'Unable to save profile.',
	)
})
