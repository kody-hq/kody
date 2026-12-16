const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { test } = require('node:test')
const {
	requestPackageAppGrant,
	signInPackageApp,
} = require('../package-app-session.cjs')

test('the helper supplies only a challenge over IPC and sets only the redeemed session', async () => {
	const origin = 'https://example.test'
	const code = 'c'.repeat(43)
	let issuedChallenge
	let issuedCookie
	const hostSession = {
		async fetch(url, request) {
			assert.equal(url, origin + '/desktop/session')
			assert.equal(request.credentials, 'include')
			const body = JSON.parse(request.body)
			assert.equal(body.kind, 'package-app-grant')
			assert.deepEqual(Object.keys(body), ['kind', 'challenge'])
			issuedChallenge = body.challenge
			return Response.json({ code })
		},
	}
	await signInPackageApp({
		origin,
		requestGrant: (challenge) =>
			requestPackageAppGrant(hostSession, origin, challenge),
		session: {
			cookies: {
				set: (cookie) => {
					issuedCookie = cookie
				},
			},
		},
		async fetch(url, request) {
			assert.equal(url, origin + '/desktop/session')
			assert.equal(request.credentials, 'omit')
			const data = JSON.parse(request.body)
			assert.equal(data.kind, 'package-app-session')
			assert.equal(data.code, code)
			assert.equal(
				createHash('sha256').update(data.verifier).digest('base64url'),
				issuedChallenge,
			)
			return new Response(null, {
				status: 204,
				headers: {
					'Set-Cookie':
						'__Host-kody_session=derived; Path=/; Secure; HttpOnly; Max-Age=600',
				},
			})
		},
	})
	assert.deepEqual(issuedCookie, {
		url: origin,
		name: '__Host-kody_session',
		value: 'derived',
		path: '/',
		httpOnly: true,
		secure: true,
		sameSite: 'lax',
	})
})
