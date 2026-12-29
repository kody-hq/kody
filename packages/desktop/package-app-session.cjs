const { createHash, randomBytes } = require('node:crypto')
const {
	isDesktopSessionCookie,
	readDesktopSessionCookie,
} = require('./browser-login.cjs')

const secretPattern = /^[A-Za-z0-9_-]{43}$/

function watchPackageAppAccount(session, origin, changed, failed) {
	const host = new URL(origin).hostname
	const secure = new URL(origin).protocol === 'https:'
	let account
	let verified = false
	let revision = 0
	let queue = Promise.resolve()
	function refresh(cookieChanged) {
		queue = queue
			.then(async () => {
				verified = false
				let next
				try {
					const cookies = (await session.cookies.get({ url: origin })).filter(
						({ name }) => isDesktopSessionCookie(name, secure),
					)
					if (new Set(cookies.map(({ name }) => name)).size !== cookies.length)
						throw new Error('Could not verify the active Kody account.')
					next = cookies.length ? await readAccount() : null
				} catch (error) {
					if (cookieChanged) await changed()
					throw error
				}
				if (cookieChanged && account !== next) await changed()
				account = next
				verified = true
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
		if (result?.ok === false && !Object.hasOwn(result, 'activeAccountId'))
			return null
		if (
			result?.ok === true &&
			typeof result.activeAccountId === 'string' &&
			result.activeAccountId.trim()
		)
			return result.activeAccountId
		throw new Error('Could not verify the active Kody account.')
	}
	session.cookies.on('changed', (_event, cookie, cause, removed) => {
		if (
			isDesktopSessionCookie(cookie.name, secure) &&
			cookie.domain === host &&
			!(removed && cause === 'overwrite')
		) {
			revision++
			void refresh(true)
		}
	})
	return {
		ready: refresh(false),
		async withVerifiedAccount(issue) {
			const expectedRevision = revision
			const pending = queue
			await pending
			if (expectedRevision === revision && !verified) {
				if (queue === pending) refresh(account !== undefined)
				await queue
			}
			if (expectedRevision !== revision || !verified || !account)
				throw new Error('Could not verify the active Kody account.')
			const grant = await issue(account)
			if (expectedRevision !== revision)
				throw new Error('The Kody session changed during package app sign-in.')
			return grant
		},
	}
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

async function requestPackageAppGrant(session, origin, challenge, accountId) {
	if (typeof challenge !== 'string' || !secretPattern.test(challenge))
		throw new Error('Invalid package app sign-in challenge.')
	const request = post(
		{ kind: 'package-app-grant', challenge, accountId },
		{ credentials: 'include' },
	)
	let result
	try {
		const response = await session.fetch(`${origin}/desktop/session`, request)
		if (!response.ok) throw new Error('Sign in to Kody to open this app.')
		result = await response.json()
	} catch (error) {
		if (
			error?.name === 'TimeoutError' ||
			(request.signal.aborted && error?.name === 'AbortError') ||
			error instanceof TypeError ||
			/^net::ERR_/.test(error?.message)
		)
			return { retry: true }
		throw error
	}
	if (typeof result?.code !== 'string' || !secretPattern.test(result.code))
		throw new Error('The package app sign-in could not be issued.')
	return result.code
}

async function signInPackageApp({
	origin,
	requestGrant,
	session,
	fetch,
	signal,
}) {
	async function requestGrantAttempt() {
		signal?.throwIfAborted()
		const verifier = randomBytes(32).toString('base64url')
		const challenge = createHash('sha256').update(verifier).digest('base64url')
		return { grant: await requestGrant(challenge, signal), verifier }
	}
	const first = await requestGrantAttempt()
	const { grant: code, verifier } =
		first.grant?.retry === true ? await requestGrantAttempt() : first
	signal?.throwIfAborted()
	if (code?.retry === true)
		throw new Error('The package app sign-in could not be issued.')
	if (typeof code !== 'string' || !secretPattern.test(code))
		throw new Error('Invalid package app sign-in code.')
	const response = await fetch(
		`${origin}/desktop/session`,
		post(
			{ kind: 'package-app-session', code, verifier },
			{
				credentials: 'omit',
				...(signal && {
					signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
				}),
			},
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
	signal?.throwIfAborted()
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
