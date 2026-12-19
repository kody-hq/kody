import { DatabaseSync } from 'node:sqlite'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { expect, test, vi } from 'vitest'
import {
	listMarketingRecipients,
	setMarketingOptIn,
} from '#worker/admin/marketing.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { logAuditEventSpy } from '#worker/test-support/audit-log-spy.ts'
import {
	consoleWarn,
	silenceExpectedConsoleErrors,
} from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { setNotificationPreferences } from '#worker/notifications/preferences.ts'
import { recordMarketingVerifiedAccount } from './consent-outbox.ts'

const mocks = vi.hoisted(() => ({ sendNewsletterConfirmationEmail: vi.fn() }))
vi.mock('#worker/email/system-outbound.ts', () => ({
	sendNewsletterConfirmationEmail: mocks.sendNewsletterConfirmationEmail,
}))

const {
	buildNewsletterConfirmEmail,
	confirmNewsletterSignup,
	newsletterConfirmTokenExpiryMs,
	newsletterSignupEmailRateLimit,
	newsletterSignupIpRateLimit,
	requestNewsletterSignup,
} = await import('./signup.ts')

const now = new Date('2026-11-15T12:00:00.000Z')

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const env = {
		APP_DB: db,
		APP_BASE_URL: 'https://kody.example.com',
		SYSTEM_EMAIL_DOMAIN: 'kody.example.com',
		TURNSTILE_SITE_KEY: 'site-key',
		TURNSTILE_SECRET_KEY: 'secret-key',
	} as unknown as Env
	const siteverify = vi.fn(async (_url: unknown, _init?: RequestInit) =>
		Response.json({ success: true, hostname: 'kody.example.com' }),
	)
	vi.stubGlobal('fetch', siteverify)
	let ipCounter = 0
	function request(ip = `203.0.113.${++ipCounter}`) {
		return new Request('https://kody.example.com/newsletter', {
			method: 'POST',
			headers: { 'CF-Connecting-IP': ip },
		})
	}
	function signup(
		email: unknown,
		extra: Record<string, unknown> = {},
		ip?: string,
	) {
		return requestNewsletterSignup({
			env,
			request: request(ip),
			form: { email, turnstileToken: 'turnstile-token', ...extra },
			now,
		})
	}
	function sentToken(call = -1) {
		const input = mocks.sendNewsletterConfirmationEmail.mock.calls.at(call)![0]
		const match = /\/newsletter\/confirm\?token=([a-f0-9]{64})/.exec(input.text)
		return match![1]!
	}
	function confirm(token: string | null, at = now) {
		return confirmNewsletterSignup({ env, request: request(), token, now: at })
	}
	function user(email: string, optIn = 0, updatedAt: string | null = null) {
		const id = 'a'.repeat(64)
		sqlite
			.prepare(
				`INSERT INTO users (stable_user_id, personal_org_id, username, email, password_hash, email_verified_at) VALUES (?, 'org-1', 'reader', ?, 'hash', '2026-11-14')`,
			)
			.run(id, email)
		if (updatedAt) {
			sqlite
				.prepare(
					`INSERT INTO notification_preferences (user_id, kind, channel, enabled, source, updated_at) VALUES (?, 'newsletter', 'email', ?, 'settings', ?)`,
				)
				.run(id, optIn, updatedAt)
		}
		return id
	}
	const recipients = (audience: 'opted-in' | 'all-users' = 'opted-in') =>
		listMarketingRecipients({ db, audience, limit: 100 })
	const rows = () =>
		sqlite.prepare('SELECT * FROM newsletter_signups').all() as Array<
			Record<string, unknown>
		>
	return {
		sqlite,
		db,
		env,
		request,
		signup,
		sentToken,
		confirm,
		user,
		recipients,
		rows,
		siteverify,
	}
}

test('a sign-up only emails a confirmation link; the address joins the list when the link is confirmed, once', async () => {
	const { signup, sentToken, confirm, recipients, rows, db } = setup()
	expect(await signup('  New.Reader@Example.com ')).toEqual({ ok: true })
	expect(mocks.sendNewsletterConfirmationEmail).toHaveBeenCalledTimes(1)
	expect(mocks.sendNewsletterConfirmationEmail.mock.calls[0]![0]).toMatchObject(
		{
			to: 'new.reader@example.com',
			subject: "Confirm your What's New in Kody subscription",
		},
	)
	const token = sentToken()
	// Only a hash of the token is stored, and nobody is a recipient yet.
	expect(rows()).toEqual([
		expect.objectContaining({
			email: 'new.reader@example.com',
			status: 'pending',
			confirmed_at: null,
			token_expires_at: now.getTime() + newsletterConfirmTokenExpiryMs,
		}),
	])
	expect(JSON.stringify(rows())).not.toContain(token)
	expect((await recipients('all-users')).users).toEqual([])

	expect(await confirm(token)).toEqual({ ok: true })
	const stableId = rows()[0]!.stable_id as string
	expect(stableId).toMatch(/^[a-f0-9]{64}$/)
	expect((await recipients()).users).toEqual([
		{
			stable_user_id: stableId,
			email: 'new.reader@example.com',
			username: '',
			opted_in: true,
			opt_in_updated_at: now.toISOString(),
			opt_in_source: 'newsletter_page',
			unsubscribed: false,
		},
	])
	// The link is single use.
	expect(await confirm(token)).toEqual({ ok: false, error: 'invalid_link' })

	// Unsubscribing through the admin capability removes the address from
	// the opted-in audience and keeps the stable id.
	await setMarketingOptIn({
		db,
		stable_user_id: stableId,
		opted_in: false,
		source: 'email_link',
		occurred_at: now.toISOString(),
	})
	expect((await recipients()).users).toEqual([])
	expect((await recipients('all-users')).users).toEqual([
		expect.objectContaining({
			stable_user_id: stableId,
			opted_in: false,
			opt_in_source: 'email_link',
			unsubscribed: true,
		}),
	])
	// Signing up again needs a fresh confirmation and keeps the same id.
	await signup('new.reader@example.com')
	expect((await recipients()).users).toEqual([])
	expect(await confirm(sentToken())).toEqual({ ok: true })
	expect((await recipients()).users[0]).toMatchObject({
		stable_user_id: stableId,
		opt_in_source: 'newsletter_page',
	})
	expect(logAuditEventSpy).toHaveBeenCalledWith(
		expect.objectContaining({
			action: 'newsletter_signup_confirm',
			result: 'success',
		}),
	)
})

test('a pending sign-up cannot be switched on without its link', async () => {
	const { signup, rows, db, recipients } = setup()
	await signup('pending@example.com')
	await expect(
		setMarketingOptIn({
			db,
			stable_user_id: rows()[0]!.stable_id as string,
			opted_in: true,
			source: 'admin',
		}),
	).rejects.toThrow('User not found.')
	expect((await recipients('all-users')).users).toEqual([])
})

test('expired, malformed, and missing tokens confirm nothing; a newer link replaces the older one', async () => {
	const { signup, sentToken, confirm, recipients } = setup()
	await signup('late@example.com')
	const first = sentToken()
	for (const token of [null, '', 'nope', 'A'.repeat(64), 'b'.repeat(64)])
		expect(await confirm(token)).toEqual({ ok: false, error: 'invalid_link' })
	expect(
		await confirm(
			first,
			new Date(now.getTime() + newsletterConfirmTokenExpiryMs),
		),
	).toEqual({ ok: false, error: 'invalid_link' })
	await signup('late@example.com')
	const second = sentToken()
	expect(second).not.toBe(first)
	expect(await confirm(first)).toEqual({ ok: false, error: 'invalid_link' })
	expect((await recipients('all-users')).users).toEqual([])
	expect(await confirm(second)).toEqual({ ok: true })
	expect((await recipients()).users).toHaveLength(1)
})

test('a slower signup request cannot replace a newer emailed link', async () => {
	const { env, db, request, rows, sentToken, confirm } = setup()
	const resume = Promise.withResolvers<void>()
	const delayed = Object.assign({}, db, {
		async batch<T>(statements: Array<D1PreparedStatement>) {
			await resume.promise
			return db.batch<T>(statements)
		},
	})
	const send = (database: D1Database) =>
		requestNewsletterSignup({
			env: { ...env, APP_DB: database },
			request: request(),
			form: { email: 'slow@example.com', turnstileToken: 'turnstile-token' },
		})
	mocks.sendNewsletterConfirmationEmail.mockClear()
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		vi.setSystemTime(now)
		const first = send(delayed)
		const later = new Date(now.getTime() + 1_000)
		vi.setSystemTime(later)
		expect(await send(db)).toEqual({ ok: true })
		const mailed = sentToken()
		resume.resolve()
		expect(await first).toEqual({ ok: true })
		expect(mocks.sendNewsletterConfirmationEmail).toHaveBeenCalledTimes(1)
		expect(rows()[0]!.requested_at).toBe(later.toISOString())
		expect(await confirm(mailed, later)).toEqual({ ok: true })
	} finally {
		resume.resolve()
		vi.useRealTimers()
	}
})

test('invalid addresses are rejected without an email', async () => {
	const { signup, rows } = setup()
	for (const email of [
		undefined,
		'',
		'nope',
		'a@b',
		'two@@example.com',
		'a b@example.com',
		"o'connor@example.com",
		`${'x'.repeat(250)}@example.com`,
	])
		expect(await signup(email)).toEqual({ ok: false, error: 'invalid_email' })
	expect(mocks.sendNewsletterConfirmationEmail).not.toHaveBeenCalled()
	expect(rows()).toEqual([])
})

test('a filled honeypot gets the normal success result and no email or row', async () => {
	const { signup, rows } = setup()
	expect(await signup('bot@example.com', { kody_hp: 'https://spam' })).toEqual({
		ok: true,
	})
	expect(mocks.sendNewsletterConfirmationEmail).not.toHaveBeenCalled()
	expect(rows()).toEqual([])
})

test('rate limits: per IP is reported, per address is silent', async () => {
	const { signup } = setup()
	for (let i = 0; i < newsletterSignupIpRateLimit.maxRequests; i++)
		expect(await signup(`ip${i}@example.com`, {}, '198.51.100.7')).toEqual({
			ok: true,
		})
	expect(await signup('ip-over@example.com', {}, '198.51.100.7')).toEqual({
		ok: false,
		error: 'rate_limited',
	})
	mocks.sendNewsletterConfirmationEmail.mockClear()
	for (let i = 0; i < newsletterSignupEmailRateLimit.maxRequests + 2; i++)
		expect(await signup('flood@example.com')).toEqual({ ok: true })
	expect(mocks.sendNewsletterConfirmationEmail).toHaveBeenCalledTimes(
		newsletterSignupEmailRateLimit.maxRequests,
	)
})

test('already subscribed addresses and failed sends look like any other sign-up', async () => {
	const { signup, sentToken, confirm, user, recipients } = setup()
	await signup('again@example.com')
	await confirm(sentToken())
	user('member@example.com', 1, '2026-11-14')
	mocks.sendNewsletterConfirmationEmail.mockClear()
	expect(await signup('again@example.com')).toEqual({ ok: true })
	expect(await signup('member@example.com')).toEqual({ ok: true })
	expect(mocks.sendNewsletterConfirmationEmail).not.toHaveBeenCalled()

	consoleWarn.mockImplementation(() => {})
	mocks.sendNewsletterConfirmationEmail.mockRejectedValueOnce(
		new Error('rejected fail@example.com'),
	)
	expect(await signup('fail@example.com')).toEqual({ ok: true })
	expect(consoleWarn).toHaveBeenCalledWith(
		'newsletter-signup-confirm-email-failed',
		'rejected [email]',
	)
	expect((await recipients()).users.map((row) => row.email).sort()).toEqual([
		'again@example.com',
		'member@example.com',
	])
})

test('confirming an address with a verified account sets consent on the account and lists it once', async () => {
	const { signup, sentToken, confirm, user, recipients, sqlite } = setup()
	const id = user('member@example.com', 0, '2026-11-01')
	expect((await recipients()).users).toEqual([])
	await signup('member@example.com')
	expect((await recipients()).users).toEqual([])
	await confirm(sentToken())
	expect((await recipients('all-users')).users).toEqual([
		{
			stable_user_id: id,
			email: 'member@example.com',
			username: 'reader',
			opted_in: true,
			opt_in_updated_at: now.toISOString(),
			opt_in_source: 'newsletter_page',
			unsubscribed: false,
		},
	])
	// A later explicit choice on the account wins over the old sign-up.
	sqlite
		.prepare(
			`UPDATE notification_preferences SET enabled = 0, source = 'settings', updated_at = '2026-11-16' WHERE kind = 'newsletter' AND channel = 'email'`,
		)
		.run()
	expect((await recipients()).users).toEqual([])
})

test('a same-time account choice reports its own source after public confirmation', async () => {
	const { db, user, signup, confirm, sentToken, recipients } = setup()
	const account = user('member@example.com')
	await signup('member@example.com')
	expect(await confirm(sentToken())).toEqual({ ok: true })
	await setNotificationPreferences(db, {
		userId: account,
		source: 'settings',
		now,
		changes: [{ kind: 'newsletter', channel: 'email', enabled: true }],
	})
	expect((await recipients()).users).toMatchObject([
		{
			stable_user_id: account,
			opted_in: true,
			opt_in_source: 'settings',
			opt_in_updated_at: now.toISOString(),
		},
	])
})

test('a settings opt-out at confirmation time survives an account email change', async () => {
	const { db, sqlite, user, signup, confirm, sentToken, recipients, rows } =
		setup()
	const account = user('member@example.com')
	await signup('member@example.com')
	expect(await confirm(sentToken())).toEqual({ ok: true })
	expect((await recipients()).users).toHaveLength(1)
	const changed = await setNotificationPreferences(db, {
		userId: account,
		source: 'settings',
		now,
		changes: [{ kind: 'newsletter', channel: 'email', enabled: false }],
	})
	expect(changed).toBe(1)
	expect(rows()[0]).toMatchObject({
		status: 'unsubscribed',
		source: 'newsletter_page',
		confirmed_at: now.toISOString(),
	})
	expect((await recipients()).users).toEqual([])
	expect((await recipients('all-users')).users).toMatchObject([
		{
			stable_user_id: account,
			opted_in: false,
			unsubscribed: true,
			opt_in_source: 'settings',
			opt_in_updated_at: now.toISOString(),
		},
	])
	sqlite.prepare("UPDATE users SET email = 'moved@example.com'").run()
	expect((await recipients()).users).toEqual([])
})

test('a settings opt-out saved before public signup mirroring can request a fresh confirmation', async () => {
	const { sqlite, signup, sentToken, confirm, recipients, rows } =
		linkedRecipients()
	sqlite.exec(
		"UPDATE notification_preferences SET enabled = 0, source = 'settings'",
	)
	mocks.sendNewsletterConfirmationEmail.mockClear()
	await signup('linked@example.com')
	expect(mocks.sendNewsletterConfirmationEmail).toHaveBeenCalledTimes(1)
	expect(rows()[0]).toMatchObject({ status: 'unsubscribed' })
	expect((await recipients()).users).toEqual([])
	expect(await confirm(sentToken())).toEqual({ ok: true })
	expect((await recipients()).users).toHaveLength(1)
})

test('a sign-up confirmed before the account existed carries over while the account has made no choice', async () => {
	const { signup, sentToken, confirm, user, recipients } = setup()
	await signup('early@example.com')
	await confirm(sentToken())
	const id = user('early@example.com')
	expect((await recipients()).users).toEqual([
		expect.objectContaining({
			stable_user_id: id,
			opted_in: true,
			opt_in_source: 'newsletter_page',
			opt_in_updated_at: now.toISOString(),
			unsubscribed: false,
		}),
	])
})

test.each(['before', 'after'])(
	'an account verified %s a repeated public opt-in honors the latest choice',
	async (order) => {
		const {
			signup,
			sentToken,
			confirm,
			user,
			db,
			env,
			recipients,
			rows,
			sqlite,
		} = setup()
		const email = 'carry@example.com'
		await signup(email)
		await confirm(sentToken())
		const later = new Date(now.getTime() + 2).toISOString()
		const account = user(email)
		if (order === 'before') {
			await recordMarketingVerifiedAccount({ env, stableUserId: account, now })
		}
		await setMarketingOptIn({
			db,
			stable_user_id: String(rows()[0]!.stable_id),
			opted_in: true,
			source: 'email_link',
			occurred_at: later,
		})
		expect((await recipients()).users[0]).toMatchObject({
			stable_user_id: account,
			opt_in_source: 'newsletter_page',
			opt_in_updated_at: later,
		})
		if (order === 'after') {
			await recordMarketingVerifiedAccount({ env, stableUserId: account, now })
		}
		expect(
			sqlite
				.prepare(
					'SELECT occurred_at FROM marketing_consent_outbox WHERE recipient_id = ?',
				)
				.get(account),
		).toEqual({ occurred_at: order === 'before' ? now.toISOString() : later })
		expect(
			await setMarketingOptIn({
				db,
				stable_user_id: account,
				opted_in: false,
				source: 'admin',
				occurred_at: new Date(now.getTime() + 1).toISOString(),
			}),
		).toMatchObject({ opted_in: true, opt_in_updated_at: later })
		expect((await recipients()).users).toMatchObject([
			{ opted_in: true, opt_in_updated_at: later },
		])
		expect(rows()[0]!.confirmed_at).toBe(now.toISOString())
	},
)

test('the confirmation email states the double opt-in terms and has no em dashes', () => {
	const message = buildNewsletterConfirmEmail({
		appBaseUrl: 'https://kody.example.com',
		confirmUrl: 'https://kody.example.com/newsletter/confirm?token=abc',
	})
	expect(message.text).toContain('You are not subscribed until you do.')
	expect(message.text).toContain('expires in 7 days')
	expect(message.html).toContain(
		'https://kody.example.com/newsletter/confirm?token=abc',
	)
	expect(`${message.subject}${message.text}`).not.toContain('\u2014')
})

test('unsubscribing through either id leaves the list when an address has both a sign-up and an account', async () => {
	for (const through of ['signup', 'account'] as const) {
		const { signup, sentToken, confirm, user, recipients, rows, db, sqlite } =
			setup()
		await signup('both@example.com')
		await confirm(sentToken())
		const signupId = rows()[0]!.stable_id as string
		const userId = user('both@example.com', 1, '2026-11-16')
		await setMarketingOptIn({
			db,
			stable_user_id: through === 'signup' ? signupId : userId,
			opted_in: false,
			source: 'email_link',
		})
		expect((await recipients()).users).toEqual([])
		expect(rows()[0]!.status).toBe('unsubscribed')
		// The old sign-up must not come back if the account's address changes.
		sqlite.prepare(`UPDATE users SET email = 'moved@example.com'`).run()
		expect((await recipients()).users).toEqual([])
		// Opening the same unsubscribe link again is not an error.
		await setMarketingOptIn({
			db,
			stable_user_id: signupId,
			opted_in: false,
			source: 'email_link',
		})
	}
})

function linkedRecipients() {
	const f = setup()
	const email = 'linked@example.com'
	const account = f.user(email, 1, now.toISOString())
	const signup = 'b'.repeat(64)
	f.sqlite
		.prepare(
			`INSERT INTO newsletter_signups (stable_id, email, status, requested_at, confirmed_at, updated_at)
		 VALUES (?, ?, 'confirmed', ?, ?, ?)`,
		)
		.run(signup, email, now.toISOString(), now.toISOString(), now.toISOString())
	const preference = () =>
		f.sqlite
			.prepare(
				`SELECT enabled, updated_at, source FROM notification_preferences
		 WHERE user_id = ? AND kind = 'newsletter' AND channel = 'email'`,
			)
			.get(account)
	return { ...f, account, signupId: signup, preference }
}

test('an opt-in overtaken by an explicit unsubscribe returns the saved winner through either id', async () => {
	const earlier = new Date(now.getTime() + 1).toISOString()
	const later = new Date(now.getTime() + 2).toISOString()
	for (const viaAccount of [false, true]) {
		const { db, account, signupId, preference, rows, recipients } =
			linkedRecipients()
		// Interleave after the recipient was resolved but before its write.
		const delayed = Object.assign({}, db, {
			async batch<T>(statements: Array<D1PreparedStatement>) {
				await setMarketingOptIn({
					db,
					stable_user_id: viaAccount ? signupId : account,
					opted_in: false,
					occurred_at: later,
					source: 'email_link',
				})
				return db.batch<T>(statements)
			},
		})
		const recipient = viaAccount ? account : signupId
		expect(
			await setMarketingOptIn({
				db: delayed,
				stable_user_id: recipient,
				opted_in: true,
				occurred_at: earlier,
				source: 'admin',
			}),
		).toEqual({
			stable_user_id: recipient,
			opted_in: false,
			opt_in_updated_at: later,
			opt_in_source: 'email_link',
		})
		expect(preference()).toMatchObject({ enabled: 0, updated_at: later })
		expect(rows()[0]).toMatchObject({
			status: 'unsubscribed',
			updated_at: later,
		})
		expect((await recipients()).users).toEqual([])
		// Equal timestamps still apply in write order.
		expect(
			await setMarketingOptIn({
				db,
				stable_user_id: recipient,
				opted_in: true,
				occurred_at: later,
				source: 'admin',
			}),
		).toMatchObject({ opted_in: true, opt_in_updated_at: later })
	}
})

test('an unsubscribe cannot erase a newer choice on the other record or another notification cell', async () => {
	const earlier = new Date(now.getTime() + 1).toISOString()
	const later = new Date(now.getTime() + 2).toISOString()
	for (const viaAccount of [false, true]) {
		const { db, sqlite, account, signupId, preference, rows } =
			linkedRecipients()
		if (viaAccount) {
			sqlite.prepare('UPDATE newsletter_signups SET updated_at = ?').run(later)
		} else {
			sqlite
				.prepare('UPDATE notification_preferences SET updated_at = ?')
				.run(later)
		}
		await setMarketingOptIn({
			db,
			stable_user_id: viaAccount ? account : signupId,
			opted_in: false,
			occurred_at: earlier,
			source: 'admin',
		})
		expect(preference()).toMatchObject(
			viaAccount
				? { enabled: 0, updated_at: earlier }
				: { enabled: 1, updated_at: later },
		)
		expect(rows()[0]).toMatchObject(
			viaAccount
				? { status: 'confirmed', updated_at: later }
				: { status: 'unsubscribed', updated_at: earlier },
		)
		const before = preference()
		expect(
			await setNotificationPreferences(db, {
				userId: account,
				now,
				source: 'settings',
				changes: [
					{ kind: 'newsletter', channel: 'email', enabled: true },
					{ kind: 'connect_agent', channel: 'email', enabled: false },
				],
			}),
		).toBe(1)
		expect(preference()).toEqual(before)
		expect(
			sqlite
				.prepare(
					"SELECT enabled FROM notification_preferences WHERE kind = 'connect_agent'",
				)
				.get(),
		).toMatchObject({ enabled: 0 })
	}
})

test('a delayed confirmation preserves a later unsubscribe and a failed account mirror leaves the sign-up retryable', async () => {
	const { sqlite, user, confirm, rows, recipients } = setup()
	const email = 'confirmed@example.com'
	const token = 'c'.repeat(64)
	user(email, 0, new Date(now.getTime() + 1).toISOString())
	sqlite
		.prepare(
			`INSERT INTO newsletter_signups (stable_id, email, token_hash, token_expires_at, requested_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		)
		.run(
			'b'.repeat(64),
			email,
			await sha256Hex(token),
			now.getTime() + newsletterConfirmTokenExpiryMs,
			now.toISOString(),
			now.toISOString(),
		)
	expect(await confirm(token)).toEqual({ ok: false, error: 'invalid_link' })
	expect(rows()[0]?.status).toBe('pending')
	expect((await recipients()).users).toEqual([])
	const after = new Date(now.getTime() + 2)
	sqlite.exec(`CREATE TRIGGER fail_mirror BEFORE UPDATE ON notification_preferences
		BEGIN SELECT RAISE(ABORT, 'mirror interrupted'); END`)
	await expect(confirm(token, after)).rejects.toThrow('mirror interrupted')
	expect(rows()[0]?.status).toBe('pending')
	expect(
		sqlite
			.prepare('SELECT count(*) AS count FROM marketing_consent_outbox')
			.get()?.['count'],
	).toBe(0)
	sqlite.exec('DROP TRIGGER fail_mirror')
	expect(await confirm(token, after)).toEqual({ ok: true })
	expect((await recipients()).users).toHaveLength(1)
})

test('the sign-up lifecycle only joins the list through a confirmed link and never returns to pending', async () => {
	const { canHandle } = await import('@kody-internal/shared/state-machine.ts')
	const { newsletterSignupState: machine } = await import('./signup-state.ts')
	expect(canHandle(machine, 'pending', 'CONFIRM')).toBe(true)
	expect(canHandle(machine, 'pending', 'RESUBSCRIBE')).toBe(false)
	expect(canHandle(machine, 'pending', 'UNSUBSCRIBE')).toBe(false)
	expect(canHandle(machine, 'confirmed', 'UNSUBSCRIBE')).toBe(true)
	expect(canHandle(machine, 'confirmed', 'CONFIRM')).toBe(false)
	expect(canHandle(machine, 'unsubscribed', 'RESUBSCRIBE')).toBe(true)
	expect(canHandle(machine, 'unsubscribed', 'CONFIRM')).toBe(true)
})

test('a sign-up verifies its Turnstile token with siteverify before any email', async () => {
	const { signup, rows, siteverify } = setup()
	mocks.sendNewsletterConfirmationEmail.mockClear()

	await expect(signup('reader@example.com')).resolves.toEqual({ ok: true })

	expect(siteverify).toHaveBeenCalledTimes(1)
	const [url, init] = siteverify.mock.calls[0]!
	expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify')
	const body = init!.body as URLSearchParams
	expect(body.get('secret')).toBe('secret-key')
	expect(body.get('response')).toBe('turnstile-token')
	expect(rows()).toHaveLength(1)
	expect(mocks.sendNewsletterConfirmationEmail).toHaveBeenCalledTimes(1)
})

test('a failed or missing Turnstile check creates no sign-up and sends no email', async () => {
	const { signup, rows, siteverify } = setup()
	mocks.sendNewsletterConfirmationEmail.mockClear()
	const failed = { ok: false, error: 'verification_failed' }

	siteverify.mockResolvedValueOnce(
		Response.json({
			success: false,
			'error-codes': ['invalid-input-response'],
		}),
	)
	await expect(signup('reader@example.com')).resolves.toEqual(failed)

	// A token minted for another hostname is refused too.
	consoleWarn.mockImplementation(() => {})
	siteverify.mockResolvedValueOnce(
		Response.json({ success: true, hostname: 'elsewhere.example.com' }),
	)
	await expect(signup('reader@example.com')).resolves.toEqual(failed)

	siteverify.mockRejectedValueOnce(new Error('siteverify is down'))
	await expect(signup('reader@example.com')).resolves.toEqual(failed)

	siteverify.mockClear()
	await expect(
		signup('reader@example.com', { turnstileToken: '' }),
	).resolves.toEqual(failed)
	expect(siteverify).not.toHaveBeenCalled()

	expect(rows()).toEqual([])
	expect(mocks.sendNewsletterConfirmationEmail).not.toHaveBeenCalled()
})

test('repeating a consent choice reports the stored source and time', async () => {
	const { signup, sentToken, confirm, db, recipients, rows } = setup()
	await signup('again@example.com')
	await confirm(sentToken())
	const stableId = rows()[0]!.stable_id as string
	const repeated = await setMarketingOptIn({
		db,
		stable_user_id: stableId,
		opted_in: true,
		source: 'admin',
	})
	const [listed] = (await recipients()).users
	expect(repeated).toEqual({
		stable_user_id: stableId,
		opted_in: true,
		opt_in_updated_at: listed!.opt_in_updated_at,
		opt_in_source: 'newsletter_page',
	})
})

test('a newer dated repeat prevents a delayed opposite choice on a public signup', async () => {
	const earlier = new Date(now.getTime() + 1).toISOString()
	const later = new Date(now.getTime() + 2).toISOString()
	for (const optedIn of [false, true]) {
		const { signup, sentToken, confirm, db, recipients, rows } = setup()
		await signup('repeat@example.com')
		await confirm(sentToken())
		const recipient = rows()[0]!.stable_id as string
		if (!optedIn) {
			await setMarketingOptIn({
				db,
				stable_user_id: recipient,
				opted_in: false,
				source: 'admin',
				occurred_at: now.toISOString(),
			})
		}
		const repeated = await setMarketingOptIn({
			db,
			stable_user_id: recipient,
			opted_in: optedIn,
			source: 'email_link',
			occurred_at: later,
		})
		expect(repeated).toMatchObject({
			opted_in: optedIn,
			opt_in_updated_at: later,
			opt_in_source: optedIn ? 'newsletter_page' : 'admin',
		})
		expect(
			await setMarketingOptIn({
				db,
				stable_user_id: recipient,
				opted_in: !optedIn,
				source: 'admin',
				occurred_at: earlier,
			}),
		).toEqual(repeated)
		expect(rows()[0]!.confirmed_at).toBe(now.toISOString())
		expect((await recipients()).users).toHaveLength(optedIn ? 1 : 0)
	}
})

test('a repeated account unsubscribe also supersedes an older opt-in sent to its signup id', async () => {
	const { db, account, signupId, rows } = linkedRecipients()
	const earlier = new Date(now.getTime() + 1).toISOString()
	const later = new Date(now.getTime() + 2).toISOString()
	for (const occurred_at of [now.toISOString(), later]) {
		await setMarketingOptIn({
			db,
			stable_user_id: account,
			opted_in: false,
			source: 'email_link',
			occurred_at,
		})
	}
	expect(
		await setMarketingOptIn({
			db,
			stable_user_id: signupId,
			opted_in: true,
			source: 'admin',
			occurred_at: earlier,
		}),
	).toMatchObject({ opted_in: false, opt_in_updated_at: later })
	expect(rows()[0]).toMatchObject({ status: 'unsubscribed', updated_at: later })
})

test('a failed consent record leaves the token usable, and a failed queue send leaves one durable event', async () => {
	const { env, signup, sentToken, confirm, user, sqlite, rows, recipients } =
		setup()
	const email = 'retry-consent@example.com'
	const account = user(email)
	const send = vi.fn(async () => {
		throw new Error('queue down')
	})
	Object.assign(env, { PACKAGE_EVENTS_DISPATCH_QUEUE: { send } })
	await signup(email)
	const token = sentToken()
	sqlite.exec(`CREATE TRIGGER reject_event BEFORE INSERT ON marketing_consent_outbox
		BEGIN SELECT RAISE(ABORT, 'event not recorded'); END`)
	await expect(confirm(token)).rejects.toThrow('event not recorded')
	expect(rows()[0]!.status).toBe('pending')
	expect((await recipients()).users).toEqual([])
	expect(send).not.toHaveBeenCalled()
	sqlite.exec('DROP TRIGGER reject_event')
	silenceExpectedConsoleErrors(['marketing-consent-outbox-enqueue-failed'])
	expect(await confirm(token)).toEqual({ ok: true })
	expect(await confirm(token)).toEqual({ ok: false, error: 'invalid_link' })
	expect((await recipients()).users).toHaveLength(1)
	expect(send).toHaveBeenCalledTimes(1)
	const events = sqlite
		.prepare('SELECT id, recipient_id, opted_in FROM marketing_consent_outbox')
		.all()
	expect(events).toEqual([
		{ id: expect.any(String), recipient_id: account, opted_in: 1 },
	])
	expect(send).toHaveBeenCalledWith({
		kind: 'marketing-consent-outbox',
		outboxId: events[0]!.id,
	})
})

test('confirming records the consent change for the newsletter ledger, under the account id when there is one', async () => {
	const { signup, sentToken, confirm, user, rows, sqlite } = setup()
	const outbox = () =>
		sqlite
			.prepare(
				`SELECT recipient_id AS stable_user_id, opted_in, source, occurred_at FROM marketing_consent_outbox ORDER BY created_at, rowid`,
			)
			.all()
	await signup('guest@example.com')
	expect(outbox()).toEqual([])
	// A bad link records nothing.
	await confirm('0'.repeat(64))
	expect(outbox()).toEqual([])
	await confirm(sentToken())
	const guestId = rows()[0]!['stable_id']
	expect(outbox()).toEqual([
		{
			stable_user_id: guestId,
			opted_in: 1,
			source: 'newsletter_page',
			occurred_at: now.toISOString(),
		},
	])
	const accountId = user('member@example.com')
	await signup('member@example.com')
	await confirm(sentToken())
	expect(outbox().at(-1)).toEqual({
		stable_user_id: accountId,
		opted_in: 1,
		source: 'newsletter_page',
		occurred_at: now.toISOString(),
	})
})
