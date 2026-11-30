import { expect, test } from 'vitest'
import {
	redactApiTokens,
	redactKodyCredentials,
	redactKodyCredentialsDeep,
} from './api-token-format.ts'

test('redactKodyCredentials redacts API tokens and CLI bootstrap codes', () => {
	const apiToken = `kody_at_${'a'.repeat(20)}_${'B'.repeat(43)}`
	const bootstrapCode = `kody_bc_${'b'.repeat(16)}_${'C'.repeat(32)}`
	const packageGitRemoteCredential = 'kody_gr1.eyJ2IjoxfQ.signature'

	expect(
		redactKodyCredentials(
			`failed ${apiToken}, ${bootstrapCode}, and ${packageGitRemoteCredential}`,
		),
	).toBe(
		'failed kody_at_[redacted], kody_bc_[redacted], and kody_gr1.[redacted]',
	)
	expect(redactApiTokens(bootstrapCode)).toBe(bootstrapCode)
})

test('redactKodyCredentialsDeep redacts credentials in nested values only', () => {
	const apiToken = `kody_at_${'a'.repeat(20)}_${'B'.repeat(43)}`
	const bootstrapCode = `kody_bc_${'b'.repeat(16)}_${'C'.repeat(32)}`

	expect(
		redactKodyCredentialsDeep({
			[apiToken]: [`request ${bootstrapCode}`],
			nested: { token: apiToken },
		}),
	).toEqual({
		[apiToken]: ['request kody_bc_[redacted]'],
		nested: { token: 'kody_at_[redacted]' },
	})

	const date = new Date()
	expect(redactKodyCredentialsDeep(date)).toBe(date)
})
