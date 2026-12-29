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
			assert.deepEqual(Object.keys(body), ['kind', 'challenge', 'accountId'])
			assert.equal(body.accountId, 'account-a')
			issuedChallenge = body.challenge
			return Response.json({ code })
		},
	}
	await signInPackageApp({
		origin,
		requestGrant: (challenge) =>
			requestPackageAppGrant(hostSession, origin, challenge, 'account-a'),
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

test('a timed-out grant is retried with a new challenge and only the second grant is redeemed', async () => {
	const origin = 'https://example.test'
	const code = 'c'.repeat(43)
	const challenges = []
	const hostSession = {
		async fetch(_url, request) {
			const { challenge, accountId } = JSON.parse(request.body)
			assert.equal(accountId, 'account-a')
			challenges.push(challenge)
			if (challenges.length === 1)
				throw new DOMException('Grant timed out', 'TimeoutError')
			return Response.json({ code })
		},
	}
	let redeemed = 0
	await signInPackageApp({
		origin,
		requestGrant: (challenge) =>
			requestPackageAppGrant(hostSession, origin, challenge, 'account-a'),
		session: { cookies: { set: () => redeemed++ } },
		async fetch(_url, request) {
			const data = JSON.parse(request.body)
			assert.equal(data.code, code)
			assert.equal(challenges.length, 2)
			assert.notEqual(challenges[0], challenges[1])
			assert.equal(
				createHash('sha256').update(data.verifier).digest('base64url'),
				challenges[1],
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
	assert.equal(redeemed, 1)
})

test('grant issuance retries a network failure only once and does not retry a denial', async () => {
	const origin = 'https://example.test'
	for (const [fetch, expectedRequests, message] of [
		[
			async () => {
				throw new Error('net::ERR_INTERNET_DISCONNECTED')
			},
			2,
			/The package app sign-in could not be issued/,
		],
		[async () => new Response(null, { status: 400 }), 1, /Sign in to Kody/],
		[
			async () => Response.json({ retry: true }),
			1,
			/The package app sign-in could not be issued/,
		],
	]) {
		let requests = 0
		await assert.rejects(
			signInPackageApp({
				origin,
				requestGrant: (challenge) =>
					requestPackageAppGrant(
						{
							fetch: (...args) => {
								requests++
								return fetch(...args)
							},
						},
						origin,
						challenge,
						'account-a',
					),
				session: { cookies: { set: assert.fail } },
				fetch: assert.fail,
			}),
			message,
		)
		assert.equal(requests, expectedRequests)
	}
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
	).ready

	const changed = async (cause, removed) => {
		cookies.emit('changed', null, cookie, cause, removed)
		await new Promise(setImmediate)
	}
	await changed('overwrite', true)
	assert.equal(reads, 1)
	cookie.name = '__Host-kody_session_renewal'
	await changed('explicit', false)
	assert.equal(reads, 2)
	assert.equal(stops, 0)
	account = 'account-b'
	cookie.name = '__Host-kody_session_retry_1'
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
	).ready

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

test('a grant request retries failed startup account verification without a cookie change', async () => {
	const cookie = { name: '__Host-kody_session', domain: 'example.test' }
	const cookies = new EventEmitter()
	cookies.get = async () => [cookie]
	const offline = new Error('Connection failed')
	const failures = []
	let reads = 0
	const watcher = watchPackageAppAccount(
		{
			cookies,
			async fetch() {
				reads++
				if (reads === 1) throw offline
				if (reads === 2) return Response.json({ ok: true })
				return Response.json({ ok: true, activeAccountId: 'account-a' })
			},
		},
		'https://example.test',
		assert.fail,
		(error) => failures.push(error),
	)
	await watcher.ready
	assert.deepEqual(failures, [offline])
	await assert.rejects(
		watcher.withVerifiedAccount(() => assert.fail('Account is ambiguous')),
		/Could not verify the active Kody account/,
	)
	const getGrant = () => watcher.withVerifiedAccount((account) => account)
	assert.deepEqual(await Promise.all([getGrant(), getGrant()]), [
		'account-a',
		'account-a',
	])
	assert.equal(reads, 3)
})

test('grants wait for account verification and are discarded when the cookie changes during issuance', async () => {
	const cookie = { name: '__Host-kody_session', domain: 'example.test' }
	const cookies = new EventEmitter()
	cookies.get = async () => [cookie]
	let account = Promise.resolve('account-a')
	let stops = 0
	const watcher = watchPackageAppAccount(
		{
			cookies,
			fetch: async () =>
				Response.json({ ok: true, activeAccountId: await account }),
		},
		'https://example.test',
		() => stops++,
		assert.fail,
	)
	await watcher.ready
	const lookup = Promise.withResolvers()
	account = lookup.promise
	cookies.emit('changed', null, cookie, 'explicit', false)
	let issued = false
	const next = watcher.withVerifiedAccount((id) => {
		issued = true
		assert.equal(stops, 1)
		return id
	})
	await new Promise(setImmediate)
	assert.equal(issued, false)
	lookup.resolve('account-b')
	assert.equal(await next, 'account-b')
	const pending = Promise.withResolvers()
	const issuing = Promise.withResolvers()
	const stale = watcher.withVerifiedAccount((id) => {
		assert.equal(id, 'account-b')
		issuing.resolve()
		return pending.promise
	})
	await issuing.promise
	cookies.emit('changed', null, cookie, 'explicit', false)
	pending.resolve('stale grant')
	await assert.rejects(stale, /session changed/)
	assert.equal(await watcher.withVerifiedAccount((id) => id), 'account-b')
	assert.equal(stops, 1)
})
