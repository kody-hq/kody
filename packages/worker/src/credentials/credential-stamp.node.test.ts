import { expect, test } from 'vitest'
import { isStoredCredentialStamp } from './credential-stamp.ts'

test('isStoredCredentialStamp rejects a dependency pin that is not an object', () => {
	const stamp = {
		version: 1,
		keys: ['RESEND'],
		depStamps: [null],
		stampHash: 'abc',
	}
	expect(isStoredCredentialStamp(stamp)).toBe(false)
	expect(
		isStoredCredentialStamp({
			...stamp,
			depStamps: [
				{
					packageId: 'pkg',
					publishedCommit: 'commit',
					stampHash: 'dep',
				},
			],
		}),
	).toBe(true)
})
