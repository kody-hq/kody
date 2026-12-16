const { createHash, randomBytes } = require('node:crypto')
const { readDesktopSessionCookie } = require('./browser-login.cjs')

const secretPattern = /^[A-Za-z0-9_-]{43}$/

function watchPackageAppAccount(session, origin, changed, failed) {
	const host = new URL(origin).hostname
	const name = '__Host-kody_session'
	let account
	let queue = Promise.resolve()
	function refresh() {
		queue = queue
			.then(async () => {
				const cookies = await session.cookies.get({ url: origin, name })
				const next = cookies.length ? await readAccount() : null
				const previous = account
				account = next
				if (previous !== undefined && previous !== next) await changed()
			})
			.catch(failed)
		return queue
	}
	async function readAccount() {
		const response = await session.fetch(`${origin}/session?accounts`, {
			credentials: 'include',
			redirect: 'error',
			cache: 'no-store',
			signal: AbortSignal.timeout(10_000),
		})
		if (!response.ok)
			throw new Error('Could not verify the active Kody account.')
		const result = await response.json()
		const next = result.ok === false ? null : result.activeAccountId
		if (next !== null && (typeof next !== 'string' || !next))
			throw new Error('Could not verify the active Kody account.')
		return next
	}
	session.cookies.on('changed', (_event, cookie, cause, removed) => {
		if (
			cookie.name === name &&
			cookie.domain === host &&
			!(removed && cause === 'overwrite')
		)
			void refresh()
	})
	return refresh()
}

function post(data, options = {}) {
	return {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		redirect: 'error',
		cache: 'no-store',
		body: JSON.stringify(data),
		signal: AbortSignal.timeout(10_000),
		...options,
	}
}

async function requestPackageAppGrant(session, origin, challenge) {
	if (typeof challenge !== 'string' || !secretPattern.test(challenge))
		throw new Error('Invalid package app sign-in challenge.')
	const response = await session.fetch(
		`${origin}/desktop/session`,
		post({ kind: 'package-app-grant', challenge }, { credentials: 'include' }),
	)
	if (!response.ok) throw new Error('Sign in to Kody to open this app.')
	const result = await response.json()
	if (typeof result?.code !== 'string' || !secretPattern.test(result.code))
		throw new Error('The package app sign-in could not be issued.')
	return result.code
}

async function signInPackageApp({ origin, requestGrant, session, fetch }) {
	const verifier = randomBytes(32).toString('base64url')
	const challenge = createHash('sha256').update(verifier).digest('base64url')
	const code = await requestGrant(challenge)
	if (typeof code !== 'string' || !secretPattern.test(code))
		throw new Error('Invalid package app sign-in code.')
	const response = await fetch(
		`${origin}/desktop/session`,
		post(
			{ kind: 'package-app-session', code, verifier },
			{ credentials: 'omit' },
		),
	)
	if (response.status !== 204)
		throw new Error('The package app sign-in expired.')
	const cookie = readDesktopSessionCookie(
		response.headers.getSetCookie(),
		origin,
	)
	if (!cookie.maxAge || cookie.maxAge <= 0)
		throw new Error('The package app sign-in expired.')
	await session.cookies.set({
		url: origin,
		name: cookie.name,
		value: cookie.value,
		path: '/',
		httpOnly: true,
		secure: !!cookie.secure,
		sameSite: 'lax',
	})
}

module.exports = {
	requestPackageAppGrant,
	signInPackageApp,
	watchPackageAppAccount,
}
