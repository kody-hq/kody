import { expect, test, vi } from 'vitest'
import {
	openState,
	resourceInputHash,
	sealState,
	secretInputHash,
} from './reconcile-inputs.ts'

test('resource inputs are lane-specific and change with the desired environment', async () => {
	vi.stubEnv('DEPLOY_RECONCILE_KEY', 'ab'.repeat(32))
	try {
		const env = { APP_BASE_URL: 'https://example.test' }
		const hash = await resourceInputHash('origin', env)
		expect(
			await resourceInputHash('origin', {
				...env,
				CLOUDFLARE_API_TOKEN: 'ignored',
			}),
		).toBe(hash)
		expect(
			await resourceInputHash('origin', { APP_BASE_URL: 'https://other.test' }),
		).not.toBe(hash)
		expect(await resourceInputHash('jobs', env)).not.toBe(hash)
	} finally {
		vi.unstubAllEnvs()
	}
})

test('secret fingerprints detect rotation and state never stores raw payloads', () => {
	const key = Buffer.alloc(32, 1)
	const desired = 'synthetic-secret-value'
	const hash = secretInputHash(key, 'account', 'worker', desired)
	expect(secretInputHash(key, 'account', 'worker', desired)).toBe(hash)
	expect(secretInputHash(key, 'account', 'worker', 'rotated')).not.toBe(hash)
	expect(hash).not.toContain(desired)
	const sealed = sealState(key, 'worker', desired)
	expect(sealed).not.toContain(desired)
	expect(openState(key, 'worker', sealed)).toBe(desired)
	expect(() => openState(key, 'other-worker', sealed)).toThrow(/authenticate/i)
})
