import { expect, test, vi } from 'vitest'
import { isAllowedPackageAppOauthRedirectUri } from './package-app-oauth-redirect-uris.ts'
import { parsePackageAppOauthClientId } from './package-app-oauth-client-id.ts'

const lookups = vi.hoisted(() => ({ app: vi.fn(), org: vi.fn() }))
vi.mock('#worker/package-app-custom-hostnames/lookup.ts', () => ({
	listVerifiedAppCustomHostnamesForPackage: lookups.app,
	listVerifiedOrgCustomHostnamesForPackage: lookups.org,
}))

function allowed(host: string) {
	return isAllowedPackageAppOauthRedirectUri({
		env: { PACKAGE_APP_BASE_URL: 'https://apps.test' } as unknown as Env,
		client: parsePackageAppOauthClientId('owner/demo')!,
		redirectUri: 'https://' + host + '/-/auth/callback',
	})
}
const overload = new Error(
	'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
)

test('platform callbacks need no custom lookup and only a failed read retries', async () => {
	lookups.app
		.mockReset()
		.mockRejectedValueOnce(overload)
		.mockResolvedValue([{ hostname: 'custom.test' }])
	lookups.org.mockReset().mockResolvedValue([])
	expect(await allowed('demo--owner.apps.test')).toBe(true)
	expect(lookups.app).not.toHaveBeenCalled()
	expect(lookups.org).not.toHaveBeenCalled()
	expect(await allowed('custom.test')).toBe(true)
	expect(lookups.app).toHaveBeenCalledTimes(2)
	expect(lookups.org).toHaveBeenCalledOnce()
})

test.each([
	[overload, 2],
	[new Error('permanent'), 1],
] as const)('fails closed on %s after %i attempts', async (error, attempts) => {
	lookups.org.mockReset().mockRejectedValue(error)
	lookups.app.mockReset().mockResolvedValue([{ hostname: 'custom.test' }])
	await expect(allowed('custom.test')).rejects.toBe(error)
	expect(lookups.org).toHaveBeenCalledTimes(attempts)
	expect(lookups.app).toHaveBeenCalledOnce()
})
