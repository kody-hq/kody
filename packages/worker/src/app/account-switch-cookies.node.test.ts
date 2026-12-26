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
	writeVisitAccounts,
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

test('without an active visit the latest saved list wins regardless of response or cookie order', async () => {
	const savedAt = Date.now()
	const account = (id: string) => ({
		stableUserId: id.repeat(64),
		email: id + '@example.test',
		issuedAt: savedAt,
		lastActiveAt: savedAt,
		rememberMe: true,
	})
	const first = account('1')
	const second = account('2')
	const third = account('3')
	const copy = async (generation: number, row: typeof first) => {
		const [, saved] = await writeVisitAccounts(
			browser(),
			secret,
			{ generation, savedAt },
			'a'.repeat(32),
			[row],
		)
		return pair(saved!)
	}
	const firstCopy = await copy(1, first)
	const secondCopy = await copy(2, second)
	const earlier = pair(
		await writeBackgroundAccounts(browser(), secret, [first], savedAt - 1),
	)
	const later = pair(
		await writeBackgroundAccounts(browser(), secret, [third], savedAt + 1),
	)
	for (const copies of [
		[firstCopy, secondCopy],
		[secondCopy, firstCopy],
	]) {
		expect(await readBackgroundAccounts(browser(...copies), secret)).toEqual([
			second,
		])
		expect(
			await readBackgroundAccounts(browser(...copies, earlier), secret),
		).toEqual([second])
		expect(
			await readBackgroundAccounts(browser(later, ...copies), secret),
		).toEqual([third])
	}
	expect(
		await readBackgroundAccounts(browser(firstCopy + 'x'), secret),
	).toEqual([])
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

test('an older Worker can read a new saved list and add an account without losing the first one', async () => {
	const saved = {
		stableUserId: personId,
		email: 'saved@example.test',
		rememberMe: true,
		issuedAt: now,
		lastActiveAt: now,
	}
	const added = {
		...saved,
		stableUserId: '2'.repeat(64),
		email: 'new@example.test',
	}
	const list = await writeBackgroundAccounts(browser(), secret, [saved], now)
	const older = createCookie('__Host-kody_accounts', { secrets: [secret] })
	const rows = JSON.parse((await older.parse(pair(list))) as string)
	expect(Array.isArray(rows)).toBe(true)
	expect(rows).toMatchObject([{ ...saved, v: 2 }])
	// The older reader copies only the fields it recognizes.
	const updated = await older.serialize(
		JSON.stringify([
			{ ...added, v: 2 },
			{ ...rows[0], pickerId: undefined },
		]),
	)
	expect(await readBackgroundAccounts(browser(pair(updated)), secret)).toEqual([
		added,
		saved,
	])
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
