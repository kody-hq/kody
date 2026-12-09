import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { createCookie } from 'remix/cookie'
import {
	createAuthCookie,
	getAuthSessionExpiresAtMs,
	isAuthSessionExpired,
	isAuthSessionInvalidatedByPasswordChange,
	isSecureRequest,
	readParsedAuthSession,
	restoreAuthCookie,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import { parsePasswordChangedAtMs } from '#app/request-auth-cache.ts'

const testCookieSecret = 'test-cookie-secret-0123456789abcdef0123456789'

test('createAuthCookie stamps issuedAt for password-change invalidation', async () => {
	setAuthSessionSecret(testCookieSecret)
	const now = 1_700_000_000_000
	const cookie = await createAuthCookie(
		{
			stableUserId: ownerIdFromStored('1').repeat(64),
			email: 'user@example.com',
			rememberMe: false,
		},
		true,
		now,
	)
	const request = new Request('https://example.com/', {
		headers: { Cookie: cookie.split(';')[0]! },
	})
	const parsed = await readParsedAuthSession(request, now)
	expect(parsed?.issuedAt).toBe(now)
	expect(parsed?.session.rememberMe).toBe(false)
	expect(
		getAuthSessionExpiresAtMs({
			rememberMe: false,
			issuedAt: parsed?.issuedAt,
		}),
	).toBe(now + 7 * 24 * 60 * 60 * 1000)
	expect(
		getAuthSessionExpiresAtMs({
			rememberMe: true,
			issuedAt: now - 24 * 60 * 60 * 1000,
		}),
	).toBe(now + 29 * 24 * 60 * 60 * 1000)
})

test('HTTPS sessions use a host-only __Host- cookie and ignore a planted kody_session', async () => {
	setAuthSessionSecret(testCookieSecret)
	const now = 1_700_000_000_000
	const victim = {
		stableUserId: ownerIdFromStored('1').repeat(64),
		email: 'victim@example.com',
		rememberMe: false,
	}
	const attacker = {
		stableUserId: ownerIdFromStored('2').repeat(64),
		email: 'attacker@example.com',
		rememberMe: false,
	}
	const secureCookie = await createAuthCookie(victim, true, now)
	expect(secureCookie).toMatch(/^__Host-kody_session=/)
	expect(secureCookie).toContain('Secure')
	expect(secureCookie).toContain('Path=/')
	expect(secureCookie).not.toMatch(/Domain=/i)

	// A sibling subdomain can only plant the unprefixed name (browsers reject
	// `__Host-` cookies with a Domain), even with a validly signed value.
	const victimPair = secureCookie.split(';')[0]!
	const attackerValue = (await createAuthCookie(attacker, true, now))
		.split(';')[0]!
		.slice('__Host-kody_session='.length)
	const planted = `kody_session=${attackerValue}`
	const read = (url: string, cookie: string) =>
		readParsedAuthSession(
			new Request(url, { headers: { Cookie: cookie } }),
			now,
		)

	await expect(read('https://kody.codes/', planted)).resolves.toBeNull()
	for (const cookie of [
		`${planted}; ${victimPair}`,
		`${victimPair}; ${planted}`,
	]) {
		const parsed = await read('https://kody.codes/', cookie)
		expect(parsed?.session.email).toBe('victim@example.com')
	}

	const insecureCookie = await createAuthCookie(victim, false, now)
	expect(insecureCookie).toMatch(/^kody_session=/)
	expect(
		(await read('http://localhost/', insecureCookie.split(';')[0]!))?.session
			.email,
	).toBe('victim@example.com')
	await expect(read('http://localhost/', victimPair)).resolves.toBeNull()
})

test('restoring an HTTPS session preserves its issue time and uses the host cookie', async () => {
	setAuthSessionSecret(testCookieSecret)
	const issuedAt = 1_700_000_000_000
	const now = issuedAt + 60_000
	const cookie = await restoreAuthCookie(
		{
			stableUserId: ownerIdFromStored('1').repeat(64),
			email: 'user@example.com',
			rememberMe: false,
			issuedAt,
			sessionId: 'c'.repeat(32),
		},
		true,
		now,
	)
	expect(cookie).toMatch(/^__Host-kody_session=/)
	const request = new Request('https://example.com/', {
		headers: { Cookie: cookie.split(';')[0]! },
	})
	await expect(readParsedAuthSession(request, now)).resolves.toMatchObject({
		issuedAt,
		sessionId: 'c'.repeat(32),
	})
})

test('absolute session lifetime rejects expired and legacy cookies', () => {
	const now = 1_700_000_000_000
	const dayMs = 24 * 60 * 60 * 1000
	const cases = [
		[false, now, false],
		[false, now - 8 * dayMs, true],
		[true, now - 8 * dayMs, false],
		[true, now - 31 * dayMs, true],
		[false, undefined, true],
	] as const
	expect(
		cases.map(([rememberMe, issuedAt]) =>
			isAuthSessionExpired({ rememberMe, issuedAt, now }),
		),
	).toEqual(cases.map(([, , expired]) => expired))
})

test('legacy numeric-id session cookies fail closed', async () => {
	setAuthSessionSecret(testCookieSecret)
	const legacyCookie = createCookie('kody_session', {
		httpOnly: true,
		sameSite: 'Lax',
		path: '/',
		secrets: [testCookieSecret],
	})
	const cookie = await legacyCookie.serialize(
		JSON.stringify({
			id: '42',
			email: 'user@example.com',
			rememberMe: false,
			issuedAt: Date.now(),
		}),
	)
	const request = new Request('http://localhost/', {
		headers: { Cookie: cookie.split(';')[0]! },
	})

	await expect(readParsedAuthSession(request)).resolves.toBeNull()
})

test('password-change invalidation covers legacy cookies, second-precision SQLite, and re-login', () => {
	expect(
		[null, '', '   ', 'not-a-timestamp'].map(parsePasswordChangedAtMs),
	).toEqual([null, null, null, null])

	const secondPrecisionChangedAt = parsePasswordChangedAtMs(
		'2026-07-25 12:00:00',
	)
	expect(secondPrecisionChangedAt).toBe(
		Date.parse('2026-07-25T12:00:00.000Z') + 999,
	)
	for (const changedAt of [
		'2026-07-25T12:00:00+00:00',
		'2026-07-25 12:00:00+00:00',
		'2026-07-25T12:00:00Z',
	]) {
		expect(parsePasswordChangedAtMs(changedAt)).toBe(
			Date.parse('2026-07-25T12:00:00Z') + 999,
		)
	}
	const msPrecisionChangedAt = parsePasswordChangedAtMs(
		'2026-07-25T12:00:00.400Z',
	)
	expect(msPrecisionChangedAt).toBe(Date.parse('2026-07-25T12:00:00.400Z'))

	const invalidationCases = [
		[undefined, null, false],
		[undefined, 100, true],
		[50, 100, true],
		[100, 100, true],
		[101, 100, false],
		[Date.parse('2026-07-25T12:00:00.500Z'), secondPrecisionChangedAt, true],
		[Date.parse('2026-07-25T12:00:01.000Z'), secondPrecisionChangedAt, false],
		[Date.parse('2026-07-25T12:00:00.300Z'), msPrecisionChangedAt, true],
		[Date.parse('2026-07-25T12:00:00.500Z'), msPrecisionChangedAt, false],
	] as const
	expect(
		invalidationCases.map(([issuedAt, passwordChangedAtMs]) =>
			isAuthSessionInvalidatedByPasswordChange({
				issuedAt,
				passwordChangedAtMs,
			}),
		),
	).toEqual(invalidationCases.map(([, , invalidated]) => invalidated))
})

test('isSecureRequest ignores client-supplied forwarding headers', () => {
	const spoofed = {
		forwarded: 'proto=http',
		'x-forwarded-proto': 'http',
	}
	expect(
		isSecureRequest(new Request('https://example.com/', { headers: spoofed })),
	).toBe(true)
	expect(
		isSecureRequest(
			new Request('http://localhost/', {
				headers: { forwarded: 'proto=https', 'x-forwarded-proto': 'https' },
			}),
		),
	).toBe(false)
})
