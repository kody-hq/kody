import assert from 'node:assert/strict'
import test from 'node:test'
import {
	assertLocalPackageScopedSecretWriteAllowed,
	localPackageScopedSecretWriteBlockReason,
	localPackageScopedSecretMutationUnavailableMessage,
	localPackageScopedSecretWriteUnavailableMessage,
} from '../src/local-package-secret-write.js'

test('only targeted secretSet can mutate package secrets from local execution', () => {
	const secret = { name: 'token', scope: 'package' }
	const targeted = { ...secret, package_id: 'pkg-1' }
	const blocked = localPackageScopedSecretMutationUnavailableMessage
	for (const [operation, input, expected] of [
		[
			'secretSet',
			{ ...secret, value: 'x' },
			localPackageScopedSecretWriteUnavailableMessage,
		],
		[
			'secretSetMany',
			{
				secrets: [
					{ name: 'a', scope: 'user', value: '1' },
					{ ...secret, value: '2' },
				],
			},
			blocked,
		],
		['secretDelete', secret, blocked],
		['secretDisconnect', secret, blocked],
		['secretSet', { ...targeted, value: 'x' }, null],
		['secretDelete', targeted, blocked],
		['secretSet', { ...secret, scope: 'user', value: 'x' }, null],
		['secretList', {}, null],
		['emailSend', {}, null],
	] as const) {
		const path = ['kody', operation]
		assert.equal(
			localPackageScopedSecretWriteBlockReason(path, [input]),
			expected,
			operation,
		)
		const check = () =>
			assertLocalPackageScopedSecretWriteAllowed(path, [input])
		if (expected === null) assert.doesNotThrow(check)
		else assert.throws(check, { message: expected })
	}
})
