const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { EventEmitter } = require('node:events')
const { test } = require('node:test')
const {
	requestPackageAppGrant,
	signInPackageApp,
	watchPackageAppAccount,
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

test('cookie renewal keeps helpers open, but account switch and sign-out stop them', async () => {
	const origin = 'https://example.test'
	const cookie = { name: '__Host-kody_session', domain: 'example.test' }
	const cookies = new EventEmitter()
	let account = 'account-a'
	cookies.get = async () => (account ? [cookie] : [])
	let reads = 0
	let stops = 0
	const failed = []
	await watchPackageAppAccount(
		{
			cookies,
			async fetch(url) {
				assert.equal(url, origin + '/session?accounts')
				reads++
				return Response.json({ ok: true, activeAccountId: account })
			},
		},
		origin,
		() => stops++,
		(error) => failed.push(error),
	)

	const changed = async (cause, removed) => {
		cookies.emit('changed', null, cookie, cause, removed)
		await new Promise(setImmediate)
	}
	await changed('overwrite', true)
	assert.equal(reads, 1)
	await changed('explicit', false)
	assert.equal(reads, 2)
	assert.equal(stops, 0)
	account = 'account-b'
	await changed('explicit', false)
	assert.equal(stops, 1)
	account = null
	await changed('explicit', true)
	assert.equal(stops, 2)
	assert.deepEqual(failed, [])
})

test('a cookie change stops helpers when the account lookup fails or is ambiguous', async () => {
	const cookie = { name: '__Host-kody_session', domain: 'example.test' }
	const cookies = new EventEmitter()
	cookies.get = async () => [cookie]
	const sameAccount = () =>
		Response.json({ ok: true, activeAccountId: 'account-a' })
	let respond = sameAccount
	let stops = 0
	const failed = []
	await watchPackageAppAccount(
		{ cookies, fetch: async () => respond() },
		'https://example.test',
		() => stops++,
		(error) => failed.push(error),
	)

	const replaceCookie = async () => {
		cookies.emit('changed', null, cookie, 'overwrite', true)
		cookies.emit('changed', null, cookie, 'explicit', false)
		await new Promise(setImmediate)
	}
	const failedLookups = [
		() => {
			throw new Error('Connection failed')
		},
		() => new Response(null, { status: 503 }),
		() => new Response('not JSON'),
		() => Response.json({ ok: true }),
		() => Response.json({ activeAccountId: 'account-a' }),
	]
	for (const [index, lookup] of failedLookups.entries()) {
		respond = lookup
		await replaceCookie()
		assert.equal(stops, index + 1)
		assert.equal(failed.length, index + 1)
	}

	respond = sameAccount
	await replaceCookie()
	assert.equal(stops, failedLookups.length)
	assert.equal(failed.length, failedLookups.length)
})
