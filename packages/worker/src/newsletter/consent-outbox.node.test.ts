import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { setMarketingOptIn } from '#worker/admin/marketing.ts'
import {
	updateNotificationCategory,
	updateNotificationPreference,
} from '#worker/app/account-notifications.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'

const mocks = vi.hoisted(() => ({
	dispatchAdminPackageSubscriptionEvent: vi.fn(),
}))
vi.mock('#worker/package-invocations/admin-package-subscriptions.ts', () => ({
	dispatchAdminPackageSubscriptionEvent:
		mocks.dispatchAdminPackageSubscriptionEvent,
}))

const {
	deliverMarketingConsentOutboxRow,
	parseMarketingConsentOutboxQueueMessage,
	recordMarketingConsentChange,
	recordMarketingVerifiedAccount,
	marketingConsentChangedTopic,
} = await import('./consent-outbox.ts')

const now = new Date('2026-11-15T12:00:00.000Z')
const accountId = 'a'.repeat(64)
const signupId = 'b'.repeat(64)

type Dispatch = {
	getParams: () => Record<string, unknown>
	buildIdempotencyKey: (savedPackage: { id: string }) => string
	topic: string
}

function setup(input: { failSend?: boolean } = {}) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const sent: Array<unknown> = []
	const queue = {
		send: vi.fn(async (body: unknown) => {
			if (input.failSend) throw new Error('queue down')
			sent.push(body)
		}),
	}
	const env = {
		APP_DB: db,
		APP_BASE_URL: 'https://kody.example.com',
		PACKAGE_EVENTS_DISPATCH_QUEUE: queue,
	} as unknown as Env
	sqlite
		.prepare(
			`INSERT INTO users (stable_user_id, personal_org_id, username, email, password_hash, email_verified_at) VALUES (?, 'org-1', 'reader', 'reader@example.com', 'hash', '2026-11-14T00:00:00.000Z')`,
		)
		.run(accountId)
	sqlite
		.prepare(
			`INSERT INTO notification_preferences (user_id, kind, channel, enabled, source, updated_at) VALUES (?, 'newsletter', 'email', 1, 'signup', '2026-11-13T00:00:00.000Z')`,
		)
		.run(accountId)
	sqlite
		.prepare(
			`INSERT INTO newsletter_signups (stable_id, email, status, requested_at, confirmed_at, updated_at) VALUES (?, 'guest@example.com', 'confirmed', ?, ?, ?)`,
		)
		.run(signupId, now.toISOString(), now.toISOString(), now.toISOString())
	const outbox = () =>
		sqlite
			.prepare(
				`SELECT id, recipient_id AS stable_user_id, opted_in, source, attempts FROM marketing_consent_outbox ORDER BY created_at, id`,
			)
			.all() as Array<{
			id: string
			stable_user_id: string
			opted_in: number | null
			source: string | null
			attempts: number
		}>
	return { env, sqlite, sent, queue, outbox }
}

beforeEach(() => {
	mocks.dispatchAdminPackageSubscriptionEvent.mockReset()
})

test('a consent change is stored and enqueued, then delivered to admin subscribers and cleared', async () => {
	const { env, sent, outbox } = setup()
	await recordMarketingConsentChange({
		env,
		stableUserId: signupId,
		optedIn: true,
		source: 'newsletter_page',
		occurredAt: now.toISOString(),
		now,
	})
	const [row] = outbox()
	expect(row).toMatchObject({
		stable_user_id: signupId,
		opted_in: 1,
		source: 'newsletter_page',
		attempts: 0,
	})
	expect(sent).toEqual([
		{ kind: 'marketing-consent-outbox', outboxId: row!.id },
	])
	expect(parseMarketingConsentOutboxQueueMessage(sent[0])).toEqual(sent[0])

	let dispatched: Dispatch | undefined
	mocks.dispatchAdminPackageSubscriptionEvent.mockImplementation(
		async (input: Dispatch) => {
			dispatched = input
			return [{ status: 200, body: {} }]
		},
	)
	await expect(
		deliverMarketingConsentOutboxRow({ env, outboxId: row!.id }),
	).resolves.toEqual({ delivered: 1 })
	expect(dispatched!.topic).toBe(marketingConsentChangedTopic)
	expect(dispatched!.getParams()).toEqual({
		event: 'marketing.consent.changed',
		event_id: row!.id,
		subscriber: {
			stable_user_id: signupId,
			email: 'guest@example.com',
			username: '',
		},
		consent: {
			opted_in: true,
			source: 'newsletter_page',
			occurred_at: now.toISOString(),
		},
	})
	expect(dispatched!.buildIdempotencyKey({ id: 'pkg-1' })).toBe(
		`marketing-consent:${row!.id}:1:pkg-1`,
	)
	expect(outbox()).toEqual([])
	// A redelivered queue message finds nothing left to send.
	await expect(
		deliverMarketingConsentOutboxRow({ env, outboxId: row!.id }),
	).resolves.toEqual({ delivered: 0 })
	expect(mocks.dispatchAdminPackageSubscriptionEvent).toHaveBeenCalledTimes(1)
})

test('a failed queue send never throws and the next change enqueues the stranded row', async () => {
	const failing = setup({ failSend: true })
	consoleError.mockImplementation(() => {})
	await expect(
		recordMarketingConsentChange({
			env: failing.env,
			stableUserId: signupId,
			optedIn: true,
			source: 'newsletter_page',
			occurredAt: now.toISOString(),
			now,
		}),
	).resolves.toBeUndefined()
	expect(consoleError).toHaveBeenCalledTimes(1)
	const [stranded] = failing.outbox()
	expect(stranded).toBeDefined()

	const sent: Array<unknown> = []
	failing.queue.send.mockImplementation(async (body: unknown) => {
		sent.push(body)
	})
	await recordMarketingConsentChange({
		env: failing.env,
		stableUserId: accountId,
		optedIn: false,
		source: 'admin',
		occurredAt: now.toISOString(),
		now: new Date(now.getTime() + 5 * 60 * 1000),
	})
	const rows = failing.outbox()
	expect(rows).toHaveLength(2)
	expect(sent).toEqual([
		{ kind: 'marketing-consent-outbox', outboxId: rows[1]!.id },
		{ kind: 'marketing-consent-outbox', outboxId: stranded!.id },
	])
})

test('a failed delivery keeps the row and throws so the queue retries with a fresh key', async () => {
	const { env, outbox } = setup()
	await recordMarketingConsentChange({
		env,
		stableUserId: accountId,
		optedIn: false,
		source: 'admin',
		occurredAt: now.toISOString(),
		now,
	})
	const [row] = outbox()
	const keys: Array<string> = []
	mocks.dispatchAdminPackageSubscriptionEvent.mockImplementation(
		async (input: Dispatch) => {
			keys.push(input.buildIdempotencyKey({ id: 'pkg-1' }))
			return [{ status: 500, body: {} }]
		},
	)
	await expect(
		deliverMarketingConsentOutboxRow({ env, outboxId: row!.id }),
	).rejects.toThrow('was not handled by 1 of 1 subscribers')
	mocks.dispatchAdminPackageSubscriptionEvent.mockRejectedValueOnce(
		new Error('discovery failed'),
	)
	await expect(
		deliverMarketingConsentOutboxRow({ env, outboxId: row!.id }),
	).rejects.toThrow('discovery failed')
	expect(outbox()).toMatchObject([{ id: row!.id, attempts: 2 }])
	mocks.dispatchAdminPackageSubscriptionEvent.mockImplementation(
		async (input: Dispatch) => {
			keys.push(input.buildIdempotencyKey({ id: 'pkg-1' }))
			return [{ status: 200, body: {} }]
		},
	)
	await deliverMarketingConsentOutboxRow({ env, outboxId: row!.id })
	expect(keys).toEqual([
		`marketing-consent:${row!.id}:1:pkg-1`,
		`marketing-consent:${row!.id}:3:pkg-1`,
	])
	expect(outbox()).toEqual([])
})

test('a verified account is announced with its sign-up choice, or with none', async () => {
	const { env, sqlite, outbox } = setup()
	await recordMarketingVerifiedAccount({ env, stableUserId: accountId, now })
	expect(outbox()).toMatchObject([
		{ stable_user_id: accountId, opted_in: 1, source: 'signup' },
	])
	sqlite.prepare(`DELETE FROM marketing_consent_outbox`).run()
	sqlite
		.prepare(`DELETE FROM notification_preferences WHERE kind = 'newsletter'`)
		.run()
	await recordMarketingVerifiedAccount({ env, stableUserId: accountId, now })
	expect(outbox()).toMatchObject([
		{ stable_user_id: accountId, opted_in: null, source: null },
	])
	// An unverified account is not a recipient yet.
	sqlite.prepare(`DELETE FROM marketing_consent_outbox`).run()
	sqlite.prepare(`UPDATE users SET email_verified_at = NULL`).run()
	await recordMarketingVerifiedAccount({ env, stableUserId: accountId, now })
	expect(outbox()).toEqual([])
})

test.each([true, false])(
	'a verified account changing newsletter settings before dispatch announces the saved choice (%s)',
	async (enabled) => {
		vi.useFakeTimers({ now, toFake: ['Date'] })
		onTestFinished(() => {
			vi.useRealTimers()
		})
		const { env, sqlite, outbox, sent } = setup()
		if (enabled) sqlite.exec('DELETE FROM notification_preferences')
		await recordMarketingVerifiedAccount({ env, stableUserId: accountId, now })
		const original = outbox()[0]!
		const account = { env, userId: accountId, enabled }
		await updateNotificationPreference({
			...account,
			kind: 'connect_agent',
			channel: 'email',
		})
		expect(outbox()).toEqual([original])
		if (enabled) {
			await updateNotificationPreference({
				...account,
				kind: 'newsletter',
				channel: 'email',
			})
		} else {
			await updateNotificationCategory({ ...account, categoryId: 'tips' })
		}
		expect(outbox()).toHaveLength(2)
		const replacement = outbox().find((row) => row.id !== original.id)!
		expect(sent).toEqual(
			[original, replacement].map(({ id }) => ({
				kind: 'marketing-consent-outbox',
				outboxId: id,
			})),
		)
		mocks.dispatchAdminPackageSubscriptionEvent.mockResolvedValue([
			{ status: 200, body: {} },
		])
		// The old opt-in must stay suppressed after the opt-out has been removed.
		const order = enabled ? [original, replacement] : [replacement, original]
		for (const row of order) {
			await deliverMarketingConsentOutboxRow({ env, outboxId: row.id })
		}
		expect(mocks.dispatchAdminPackageSubscriptionEvent).toHaveBeenCalledOnce()
		const [event] = mocks.dispatchAdminPackageSubscriptionEvent.mock
			.calls[0] as [Dispatch]
		expect(event.getParams()).toMatchObject({
			event_id: replacement.id,
			subscriber: { stable_user_id: accountId },
			consent: {
				opted_in: enabled,
				source: 'settings',
				occurred_at: now.toISOString(),
			},
		})
		expect(outbox()).toEqual([])
	},
)

test('settings roll back with a failed consent record and skip stale or unverified changes', async () => {
	vi.useFakeTimers({ now, toFake: ['Date'] })
	onTestFinished(() => {
		vi.useRealTimers()
	})
	const { env, sqlite, outbox, sent } = setup()
	const preference = () =>
		sqlite.prepare('SELECT enabled FROM notification_preferences').get()
	const disable = () =>
		updateNotificationPreference({
			env,
			userId: accountId,
			kind: 'newsletter',
			channel: 'email',
			enabled: false,
		})
	sqlite.exec(`CREATE TRIGGER fail_settings_event BEFORE INSERT ON marketing_consent_outbox
		BEGIN SELECT RAISE(ABORT, 'event unavailable'); END`)
	await expect(disable()).rejects.toThrow('event unavailable')
	expect(preference()).toEqual({ enabled: 1 })
	sqlite.exec(`DROP TRIGGER fail_settings_event;
		UPDATE notification_preferences SET updated_at = '2099-01-01', source = 'settings'`)
	await disable()
	expect(preference()).toEqual({ enabled: 1 })
	sqlite.exec(`UPDATE notification_preferences SET updated_at = '2026-01-01';
		UPDATE users SET email_verified_at = NULL`)
	await disable()
	expect(preference()).toEqual({ enabled: 0 })
	expect(outbox()).toEqual([])
	expect(sent).toEqual([])
})

test('a row whose recipient is gone is dropped without dispatching', async () => {
	const { env, sqlite, outbox } = setup()
	await recordMarketingConsentChange({
		env,
		stableUserId: signupId,
		optedIn: true,
		source: 'newsletter_page',
		occurredAt: now.toISOString(),
		now,
	})
	sqlite.prepare(`DELETE FROM newsletter_signups`).run()
	await deliverMarketingConsentOutboxRow({ env, outboxId: outbox()[0]!.id })
	expect(mocks.dispatchAdminPackageSubscriptionEvent).not.toHaveBeenCalled()
	expect(outbox()).toEqual([])
})

test('a change is kept, uncounted, while no admin package subscribes', async () => {
	const { env, outbox } = setup()
	await recordMarketingConsentChange({
		env,
		stableUserId: signupId,
		optedIn: true,
		source: 'newsletter_page',
		occurredAt: now.toISOString(),
		now,
	})
	const [row] = outbox()
	mocks.dispatchAdminPackageSubscriptionEvent.mockResolvedValue([])
	await expect(
		deliverMarketingConsentOutboxRow({ env, outboxId: row!.id }),
	).resolves.toEqual({ delivered: 0 })
	expect(outbox()).toMatchObject([{ id: row!.id, attempts: 0 }])
})

test('an account with no choice of its own is announced with the public sign-up its address confirmed', async () => {
	const { env, sqlite, outbox } = setup()
	sqlite.prepare(`UPDATE users SET email = 'guest@example.com'`).run()
	sqlite
		.prepare(`DELETE FROM notification_preferences WHERE kind = 'newsletter'`)
		.run()
	// The account's own no-choice event is newer than the sign-up it carries.
	await recordMarketingConsentChange({
		env,
		stableUserId: accountId,
		optedIn: null,
		source: null,
		occurredAt: '2026-11-16T09:00:00.000Z',
		now,
	})
	await recordMarketingVerifiedAccount({ env, stableUserId: accountId, now })
	const carried = outbox().find((row) => row.opted_in === 1)
	expect(carried).toMatchObject({
		stable_user_id: accountId,
		source: 'newsletter_page',
	})
	expect(
		sqlite
			.prepare(`SELECT occurred_at FROM marketing_consent_outbox WHERE id = ?`)
			.get(carried!.id),
	).toEqual({ occurred_at: now.toISOString() })

	// The newer no-choice row carries no consent, so the opt-in is still sent.
	mocks.dispatchAdminPackageSubscriptionEvent.mockResolvedValue([
		{ status: 200, body: {} },
	])
	await expect(
		deliverMarketingConsentOutboxRow({ env, outboxId: carried!.id }),
	).resolves.toEqual({ delivered: 1 })
})

test('without a queue binding a change is delivered inline', async () => {
	const { env, outbox } = setup()
	delete (env as Partial<Env>).PACKAGE_EVENTS_DISPATCH_QUEUE
	mocks.dispatchAdminPackageSubscriptionEvent.mockResolvedValue([
		{ status: 200, body: {} },
	])
	await recordMarketingConsentChange({
		env,
		stableUserId: signupId,
		optedIn: true,
		source: 'newsletter_page',
		occurredAt: now.toISOString(),
		now,
	})
	expect(mocks.dispatchAdminPackageSubscriptionEvent).toHaveBeenCalledTimes(1)
	expect(outbox()).toEqual([])
})

test.each([
	{ id: signupId, delayMs: 100, lateInsert: false },
	{ id: signupId, delayMs: 0, lateInsert: false },
	{ id: accountId, delayMs: 100, lateInsert: true },
	{ id: accountId, delayMs: 0, lateInsert: true },
])(
	'a delivered opt-out still supersedes a retry ($delayMs ms, late insert $lateInsert)',
	async ({ id, delayMs, lateInsert }) => {
		const { env, outbox } = setup()
		mocks.dispatchAdminPackageSubscriptionEvent.mockResolvedValue([
			{ status: 200, body: {} },
		])
		const optIn = () =>
			recordMarketingConsentChange({
				env,
				stableUserId: id,
				optedIn: true,
				source: 'admin',
				occurredAt: now.toISOString(),
				now,
			})
		if (!lateInsert) await optIn()
		const at = new Date(now.getTime() + delayMs).toISOString()
		const saved = await setMarketingOptIn({
			db: env.APP_DB,
			stable_user_id: id,
			opted_in: false,
			source: 'admin',
			occurred_at: at,
		})
		expect(saved.opted_in).toBe(false)
		await recordMarketingConsentChange({
			env,
			stableUserId: id,
			optedIn: false,
			source: 'admin',
			occurredAt: at,
			now,
		})
		const newer = outbox().find((row) => row.opted_in === 0)!
		await expect(
			deliverMarketingConsentOutboxRow({ env, outboxId: newer.id }),
		).resolves.toEqual({ delivered: 1 })
		if (lateInsert) await optIn()
		const retry = outbox().find((row) => row.opted_in === 1)
		if (retry)
			await deliverMarketingConsentOutboxRow({ env, outboxId: retry.id })
		expect(mocks.dispatchAdminPackageSubscriptionEvent).toHaveBeenCalledTimes(1)
		expect(outbox()).toEqual([])
	},
)

test('current choice survives a late conflicting event at the same time', async () => {
	const { env, outbox } = setup()
	mocks.dispatchAdminPackageSubscriptionEvent.mockResolvedValue([
		{ status: 200, body: {} },
	])
	for (const optedIn of [true, false]) {
		await recordMarketingConsentChange({
			env,
			stableUserId: signupId,
			optedIn,
			source: 'admin',
			occurredAt: now.toISOString(),
			now,
		})
	}
	for (const row of outbox().sort(
		(a, b) => Number(b.opted_in) - Number(a.opted_in),
	)) {
		await deliverMarketingConsentOutboxRow({ env, outboxId: row.id })
	}
	expect(mocks.dispatchAdminPackageSubscriptionEvent).toHaveBeenCalledTimes(1)
	const [event] = mocks.dispatchAdminPackageSubscriptionEvent.mock.calls[0] as [
		Dispatch,
	]
	expect(event.getParams()).toMatchObject({ consent: { opted_in: true } })
	expect(outbox()).toEqual([])
})

test('an older change that arrives late is dropped while a newer one for the same recipient waits', async () => {
	const { env, outbox } = setup()
	mocks.dispatchAdminPackageSubscriptionEvent.mockResolvedValue([
		{ status: 200, body: {} },
	])
	await recordMarketingConsentChange({
		env,
		stableUserId: signupId,
		optedIn: true,
		source: 'newsletter_page',
		occurredAt: '2026-11-15T12:00:00.000Z',
		now,
	})
	await recordMarketingConsentChange({
		env,
		stableUserId: signupId,
		optedIn: false,
		source: 'admin',
		occurredAt: '2026-11-15T12:05:00.000Z',
		now,
	})
	const optIn = outbox().find((row) => row.opted_in === 1)
	const optOut = outbox().find((row) => row.opted_in === 0)

	// The opt-in's retry lands first: it is superseded, so nothing is sent.
	await expect(
		deliverMarketingConsentOutboxRow({ env, outboxId: optIn!.id }),
	).resolves.toEqual({ delivered: 0 })
	expect(mocks.dispatchAdminPackageSubscriptionEvent).not.toHaveBeenCalled()
	expect(outbox().map((row) => row.id)).toEqual([optOut!.id])

	await expect(
		deliverMarketingConsentOutboxRow({ env, outboxId: optOut!.id }),
	).resolves.toEqual({ delivered: 1 })
	const dispatch = mocks.dispatchAdminPackageSubscriptionEvent.mock
		.calls[0]![0] as Dispatch
	expect(dispatch.getParams()).toMatchObject({
		consent: { opted_in: false, occurred_at: '2026-11-15T12:05:00.000Z' },
	})
	expect(outbox()).toEqual([])
})
