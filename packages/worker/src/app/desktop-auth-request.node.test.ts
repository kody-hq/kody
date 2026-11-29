import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { test, expect } from 'vitest'
import { desktopAuthHash } from './desktop-auth-crypto.server.ts'
import { parseDesktopAuthRequest } from './desktop-auth-request.ts'
const valid = {
	callback: 'http://127.0.0.1:54321/kody/desktop/callback',
	challenge: 'a'.repeat(43),
	state: 'b'.repeat(43),
	mode: 'signup',
}
test('desktop sign-in accepts only exact loopback callbacks with PKCE and state', () => {
	expect(parseDesktopAuthRequest(valid).mode).toBe('signup')
	for (const callback of [
		'https://evil.test/kody/desktop/callback',
		'http://127.0.0.1.evil.test:54321/kody/desktop/callback',
		'http://127.0.0.1:80/kody/desktop/callback',
		'http://user@127.0.0.1:54321/kody/desktop/callback',
		'http://127.0.0.1:54321/other',
		'http://127.0.0.1:54321/kody/desktop/callback?next=evil',
	])
		expect(() => parseDesktopAuthRequest({ ...valid, callback })).toThrow(
			'Invalid desktop sign-in request.',
		)
	expect(() =>
		parseDesktopAuthRequest({ ...valid, challenge: 'plain' }),
	).toThrow('Invalid desktop sign-in request.')
	expect(() => parseDesktopAuthRequest({ ...valid, state: '' })).toThrow(
		'Invalid desktop sign-in request.',
	)
})
test('PKCE uses S256 base64url', async () => {
	expect(
		await runEdge(
			desktopAuthHash('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
		),
	).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
})
