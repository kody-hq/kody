import { DatabaseSync } from 'node:sqlite'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { createCookie } from 'remix/cookie'
import { expect, test } from 'vitest'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { revokeAuthSessions } from '#app/auth-session-revocation.ts'
import {
	createPackageAppSessionCookie,
	destroyPackageAppSessionCookie,
	readPackageAppSession,
} from '#app/package-app-session.ts'

const cookieSecret = 'package-app-session-node-test-secret'
const stableUserId = testStableUserIdFromEmail('session-owner@example.com')

function createTestEnv(): Env {
	return { COOKIE_SECRET: cookieSecret } as Env
}

test('ignores unrelated cookies without requiring the package-app cookie secret', async () => {
	await expect(
		readPackageAppSession({
			request: new Request('https://owner.kody.run/packages/notes', {
				headers: { Cookie: 'kody_session=account-session; theme=dark' },
			}),
			env: {} as Env,
			slug: 'notes',
		}),
	).resolves.toBeNull()
})

test('a framed visit stays separate, host-bound, and usable only from Kody or the app itself', async () => {
	resetIsolateState()
	using db = new DatabaseSync(':memory:')
	applyAllMigrations(db, new URL('../../migrations/', import.meta.url))
	const env = {
		...createTestEnv(),
		APP_BASE_URL: 'https://kody.test',
		APP_DB: createD1FromSqlite(db),
	}
	const now = Date.now()
	const frameHost = 'notes--owner.kody.run'
	const frame = {
		origin: 'https://' + frameHost,
		sessionId: 'a'.repeat(32),
		activationId: 'b'.repeat(32),
	}
	const base = {
		env,
		secure: true,
		slug: 'notes',
		now,
		expiresAt: now + 60_000,
	}
	const session = { stableUserId, username: 'owner' }
	const [ordinary] = await createPackageAppSessionCookie({ ...base, session })
	const [embedded, clearUnpartitioned] = await createPackageAppSessionCookie({
		...base,
		session: { ...session, frame },
	})
	const pair = embedded!.split(';')[0]!
	const plain = ordinary!.split(';')[0]!
	expect(ordinary).toContain('SameSite=Lax')
	expect(ordinary).not.toContain('Partitioned')
	expect(embedded).toContain('SameSite=None')
	expect(embedded).toContain('Partitioned')
	expect(embedded).toContain('Max-Age=60')
	expect(clearUnpartitioned?.split('=')[0]).toBe(pair.split('=')[0])
	expect(clearUnpartitioned).toContain('Max-Age=0')
	expect(clearUnpartitioned).toContain('SameSite=None')
	expect(clearUnpartitioned).not.toContain('Partitioned')
	const fromKody = {
		'Sec-Fetch-Dest': 'iframe',
		'Sec-Fetch-Site': 'cross-site',
		Referer: 'https://kody.test/',
	}
	const fromApp = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'empty' }
	function read(
		headers: Record<string, string>,
		cookie = pair,
		host = frameHost,
	) {
		return readPackageAppSession({
			env,
			now,
			slug: base.slug,
			request: new Request('https://' + host, {
				headers: { Cookie: cookie, ...headers },
			}),
		})
	}
	for (const headers of [
		fromKody,
		fromApp,
		{ Origin: 'https://' + frameHost },
	]) {
		expect((await read(headers))?.session).toEqual({ ...session, frame })
	}
	const rejected: Array<Record<string, string>> = [
		{},
		{ ...fromKody, Referer: 'https://other.test/' },
		{ ...fromKody, 'Sec-Fetch-Dest': 'image' },
		{ ...fromApp, 'Sec-Fetch-Dest': 'document' },
		{ Origin: 'https://other.test' },
	]
	for (const headers of rejected) expect(await read(headers)).toBeNull()
	expect(await read(fromApp, pair, 'other.kody.run')).toBeNull()
	expect(await read(fromApp, pair.replace('_frame=', '='))).toBeNull()
	expect(await read(fromApp, plain.replace('=', '_frame='))).toBeNull()
	expect(await read(fromKody, plain)).toBeNull()
	expect((await read(fromKody, plain + '; ' + pair))?.session).toEqual({
		...session,
		frame,
	})
	expect((await read(fromApp, plain + '; ' + pair))?.session).toEqual(session)
	const nextFrame = {
		...frame,
		sessionId: 'c'.repeat(32),
		activationId: 'd'.repeat(32),
	}
	const [nextCookie] = await createPackageAppSessionCookie({
		...base,
		session: { ...session, frame: nextFrame },
	})
	const nextPair = nextCookie!.split(';')[0]!
	const bothOrders = [pair + '; ' + nextPair, nextPair + '; ' + pair]
	// Two live visits are ambiguous. Require a fresh handoff in either order.
	for (const cookies of bothOrders)
		expect(await read(fromKody, cookies)).toBeNull()
	// Even a signed session must match the visit named by its cookie.
	expect(
		await read(
			fromKody,
			pair.replace(pair.split('=')[0]!, nextPair.split('=')[0]!),
		),
	).toBeNull()
	await revokeAuthSessions(env.APP_DB, [
		{ personId: stableUserId, sessionId: frame.sessionId },
	])
	for (const cookies of bothOrders) {
		expect((await read(fromKody, cookies))?.session.frame).toEqual(nextFrame)
	}
	expect(await read(fromApp)).toBeNull()
	expect(await read(fromKody, plain + '; ' + pair)).toBeNull()
	expect((await read(fromApp, plain))?.session).toEqual(session)
	const [cleared] = await destroyPackageAppSessionCookie({
		...base,
		frameRequest: new Request(frame.origin, { headers: { Cookie: pair } }),
	})
	expect(cleared?.split('=')[0]).toBe(pair.split('=')[0])
	expect(cleared).toContain('Partitioned')
	expect(cleared).toContain('Max-Age=0')
})

test('per-app sessions on one host: logout of A leaves B signed in', async () => {
	resetIsolateState()
	const env = createTestEnv()
	const now = 1_700_000_000_000
	const expiresAt = now + 60 * 60 * 1000
	const session = { stableUserId, username: 'owner' }

	const cookiesA = await createPackageAppSessionCookie({
		env,
		session,
		slug: 'notes',
		secure: true,
		expiresAt,
		now,
	})
	const cookiesB = await createPackageAppSessionCookie({
		env,
		session,
		slug: 'worlds',
		secure: true,
		expiresAt,
		now: now + 1,
	})
	const pairA = cookiesA[0]?.split(';')[0] ?? ''
	const pairB = cookiesB[0]?.split(';')[0] ?? ''
	expect(pairA).toMatch(/^__Host-kody_pkg_session_[\w-]+=/)
	expect(pairB).toMatch(/^__Host-kody_pkg_session_[\w-]+=/)
	expect(pairA.split('=')[0]).not.toBe(pairB.split('=')[0])

	const both = `${pairA}; ${pairB}`
	const requestBoth = new Request('https://owner.kody.run/packages/notes', {
		headers: { Cookie: both },
	})
	await expect(
		readPackageAppSession({
			request: requestBoth,
			env,
			slug: 'notes',
			now,
		}),
	).resolves.toMatchObject({ session })
	await expect(
		readPackageAppSession({
			request: requestBoth,
			env,
			slug: 'worlds',
			now,
		}),
	).resolves.toMatchObject({ session })

	const clearedA = await destroyPackageAppSessionCookie({
		env,
		slug: 'notes',
		secure: true,
	})
	expect(
		clearedA.some((header) => header.startsWith(`${pairA.split('=')[0]}=`)),
	).toBe(true)
	// Simulate the browser dropping expired cookies named in Set-Cookie.
	const clearedNames = new Set(
		clearedA.map((header) => header.split('=')[0]?.trim()).filter(Boolean),
	)
	const remaining = both
		.split(';')
		.map((part) => part.trim())
		.filter((part) => {
			const name = part.split('=')[0]
			return name && !clearedNames.has(name)
		})
		.join('; ')

	await expect(
		readPackageAppSession({
			request: new Request('https://owner.kody.run/packages/notes', {
				headers: { Cookie: remaining },
			}),
			env,
			slug: 'notes',
			now,
		}),
	).resolves.toBeNull()
	await expect(
		readPackageAppSession({
			request: new Request('https://owner.kody.run/packages/worlds', {
				headers: { Cookie: remaining },
			}),
			env,
			slug: 'worlds',
			now,
		}),
	).resolves.toMatchObject({ session })
})

test('host-wide pre-per-app cookie names are ignored', async () => {
	resetIsolateState()
	const env = createTestEnv()
	const now = 1_700_000_000_000
	const legacyCookie = createCookie('__Host-kody_pkg_session', {
		httpOnly: true,
		sameSite: 'Lax',
		path: '/',
		secure: true,
		secrets: [
			await sha256Base64Url(`kody-package-app-session:v2:${cookieSecret}`),
		],
	})
	const legacyPair =
		(
			await legacyCookie.serialize(
				JSON.stringify({
					v: 2,
					stableUserId,
					pkgUsername: 'owner',
					issuedAt: now,
					expiresAt: now + 60 * 60 * 1000,
				}),
			)
		).split(';')[0] ?? ''

	await expect(
		readPackageAppSession({
			request: new Request('https://owner.kody.run/packages/notes', {
				headers: { Cookie: legacyPair },
			}),
			env,
			slug: 'notes',
			now,
		}),
	).resolves.toBeNull()

	const cleared = await destroyPackageAppSessionCookie({
		env,
		slug: 'notes',
		secure: true,
	})
	expect(
		cleared.some((header) => header.startsWith('__Host-kody_pkg_session=')),
	).toBe(false)
	expect(
		cleared.every((header) => header.startsWith('__Host-kody_pkg_session_')),
	).toBe(true)
})

test('secure requests ignore unprefixed session cookie names a sibling subdomain could toss', async () => {
	resetIsolateState()
	const env = createTestEnv()
	const now = 1_700_000_000_000
	const expiresAt = now + 60 * 60 * 1000
	const session = { stableUserId, username: 'owner' }
	const [secureSetCookie] = await createPackageAppSessionCookie({
		env,
		session,
		slug: 'notes',
		secure: true,
		expiresAt,
		now,
	})
	const securePair = secureSetCookie?.split(';')[0] ?? ''
	const separator = securePair.indexOf('=')
	const secureName = securePair.slice(0, separator)
	const signedValue = securePair.slice(separator + 1)
	const unprefixedName = secureName.replace(/^__Host-/, '')
	expect(unprefixedName).toMatch(/^kody_pkg_session_[\w-]+$/)
	const read = (url: string, cookie: string) =>
		readPackageAppSession({
			request: new Request(url, { headers: { Cookie: cookie } }),
			env,
			slug: 'notes',
			now,
		})

	await expect(
		read('https://owner.kody.run/notes', `${unprefixedName}=${signedValue}`),
	).resolves.toBeNull()
	await expect(
		read(
			'http://owner.packages.localhost/notes',
			`${unprefixedName}=${signedValue}`,
		),
	).resolves.toMatchObject({ session })
	await expect(
		read('https://owner.kody.run/notes', `kody_pkg_session=${signedValue}`),
	).resolves.toBeNull()
	await expect(
		read(
			'http://owner.packages.localhost/notes',
			`kody_pkg_session=${signedValue}`,
		),
	).resolves.toBeNull()
	await expect(
		read('https://owner.kody.run/notes', securePair),
	).resolves.toMatchObject({ session })
	await expect(
		read('http://owner.packages.localhost/notes', securePair),
	).resolves.toBeNull()
})
