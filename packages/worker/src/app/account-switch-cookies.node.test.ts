import { expect, test } from 'vitest'
import { createCookie } from 'remix/cookie'
import { maxBrowserAccounts } from '#universal/account-switching.ts'
import {
	clearAddAccountIntent,
	readAccountPicker,
	readAddAccountIntent,
	readBackgroundAccounts,
	writeAddAccountIntent,
	writeBackgroundAccounts,
} from './account-switch-cookies.ts'
import { requestHasSessionCookie } from './anonymous-html-cache.ts'

const secret = 'test-signing-key'
const now = Date.UTC(2025, 0, 20)
const day = 86_400_000
const personId = '1'.repeat(64)

function pair(header: string) {
	return header.split(';')[0]!
}

function browser(...cookies: Array<string>) {
	return new Request('https://example.test', {
		headers: { Cookie: cookies.join('; ') },
	})
}

test('the side cookie is bounded, signed, prunes expired entries and keeps their original expiry', async () => {
	expect(maxBrowserAccounts).toBe(5)
	const rows = Array.from({ length: maxBrowserAccounts - 1 }, (_, index) => ({
		stableUserId: String(index + 1).repeat(64),
		email: 'person@example.test',
		issuedAt: now - day,
		rememberMe: index === 0,
		lastActiveAt: now,
	}))
	const expired = {
		...rows[0]!,
		stableUserId: 'a'.repeat(64),
		issuedAt: now - 40 * day,
	}
	const cookie = await writeBackgroundAccounts(
		browser(),
		secret,
		[...rows, expired],
		now,
	)
	expect(cookie).toContain('Max-Age=2505600')
	expect(cookie).toContain('Secure')
	expect(cookie.length).toBeLessThan(4096)
	expect(await readBackgroundAccounts(browser(pair(cookie)), secret)).toEqual(
		rows,
	)
	expect(requestHasSessionCookie(browser(pair(cookie)))).toBe(true)
	expect(requestHasSessionCookie(browser('kody_accounts=invalid'))).toBe(true)
	expect(
		await readBackgroundAccounts(browser(pair(cookie) + 'x'), secret),
	).toEqual([])
	await expect(
		writeBackgroundAccounts(
			browser(),
			secret,
			[...rows, { ...expired, issuedAt: now }],
			now,
		),
	).rejects.toThrow('Invalid background account count.')
})

test('signed lists from before picker IDs still work and each new list gets its own ID', async () => {
	const row = {
		stableUserId: personId,
		email: 'saved@example.test',
		rememberMe: true,
		issuedAt: now,
		lastActiveAt: now,
	}
	const legacy = await createCookie('__Host-kody_accounts', {
		secrets: [secret],
	}).serialize(JSON.stringify([{ ...row, v: 2 }]))
	expect(await readBackgroundAccounts(browser(pair(legacy)), secret)).toEqual([
		row,
	])
	const writeAndRead = async () =>
		readAccountPicker(
			browser(
				pair(await writeBackgroundAccounts(browser(), secret, [row], now)),
			),
			secret,
		)
	const first = await writeAndRead()
	const second = await writeAndRead()
	expect(first?.accounts).toEqual([row])
	expect(first?.id).toBeTruthy()
	expect(second?.id).not.toBe(first?.id)
})

test('add intent is bound to the exact active session and is absent after clearing', async () => {
	const active = '__Host-kody_session=original'
	const cookie = pair(
		await writeAddAccountIntent(browser(active), secret, personId, now),
	)
	expect(
		await readAddAccountIntent(browser(active, cookie), secret, personId, now),
	).toBe(true)
	expect(
		await readAddAccountIntent(
			browser('__Host-kody_session=reissued', 'kody_session=original', cookie),
			secret,
			personId,
			now,
		),
	).toBe(false)
	expect(
		await readAddAccountIntent(
			browser(active, cookie),
			secret,
			'2'.repeat(64),
			now,
		),
	).toBe(false)
	expect(
		await readAddAccountIntent(
			browser(active, cookie),
			secret,
			personId,
			now + 600_000,
		),
	).toBe(false)
	const cleared = await clearAddAccountIntent(browser(active), secret)
	expect(cleared).toContain('Max-Age=0')
	expect(
		await readAddAccountIntent(
			browser(active, pair(cleared)),
			secret,
			personId,
			now,
		),
	).toBe(false)
})
