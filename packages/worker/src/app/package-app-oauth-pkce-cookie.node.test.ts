import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { expect, test } from 'vitest'
import {
	createPackageAppOauthPkceCookie,
	readPackageAppOauthPkceState,
} from '#app/package-app-oauth-pkce-cookie.ts'
import { packageAppOauthPkceCookieName } from '#universal/package-app-oauth-paths.ts'

test('package-app OAuth PKCE cookie is HttpOnly', async () => {
	resetIsolateState()
	const cookie = await createPackageAppOauthPkceCookie({
		env: {
			COOKIE_SECRET: 'PACKAGE_APP_TEST_COOKIE_SECRET_32_CHARS_MINIMUM',
		} as unknown as Env,
		secure: true,
		state: {
			v: 1,
			verifier: 'test-verifier',
			state: 'test-state',
			returnTo: '/',
			orgUsername: 'owner',
			kodyId: 'demo',
			scopes: ['profile'],
			clientId: 'owner/demo',
		},
	})
	expect(cookie).toMatch(new RegExp(`^${packageAppOauthPkceCookieName}=`))
	expect(cookie).toContain('HttpOnly')
})

test('on HTTPS only the __Host- PKCE cookie is read', async () => {
	resetIsolateState()
	const env = {
		COOKIE_SECRET: 'PACKAGE_APP_TEST_COOKIE_SECRET_32_CHARS_MINIMUM',
	} as unknown as Env
	const state = {
		v: 1 as const,
		verifier: 'test-verifier',
		state: 'test-state',
		returnTo: '/',
		orgUsername: 'owner',
		kodyId: 'demo',
		scopes: ['profile' as const],
		clientId: 'owner/demo',
	}
	const pair = (
		await createPackageAppOauthPkceCookie({ env, secure: true, state })
	).split(';')[0]!
	const plainPair = pair.replace(/^__Host-/, '')
	expect(plainPair).not.toBe(pair)
	const read = (url: string, cookie: string) =>
		readPackageAppOauthPkceState({
			env,
			request: new Request(url, { headers: { Cookie: cookie } }),
		})
	await expect(read('https://app.example.test/', pair)).resolves.toEqual(state)
	await expect(read('https://app.example.test/', plainPair)).resolves.toBeNull()
	await expect(read('http://localhost/', plainPair)).resolves.toEqual(state)
})
