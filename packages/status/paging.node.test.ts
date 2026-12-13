import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import {
	mintStatusPushProof,
	statusHmac,
} from '@kody-internal/shared/status-push-proof.ts'
import { base64UrlEncode } from '@kody-internal/shared/web-push.ts'
import { expect, test, vi } from 'vitest'
import { OpsOutbox } from './ops-outbox.ts'
import { deliverOpsChannel, type OpsPage } from './ops-paging.ts'
import {
	handleOpsSubscriptions,
	OpsSubscriptions,
} from './ops-subscriptions.ts'
import { handleSentryAlert, parseSentryAlert } from './sentry-alert.ts'

const page: OpsPage = {
	id: 'probe:app:2026-12-04:opened',
	kind: 'incident_opened',
	title: 'App down',
	body: 'The app is unavailable.',
	url: 'https://status.example.com/',
	severity: 'critical',
}
const now = Date.parse('2026-12-04T20:00:00Z')
const secret = 'test-signing-secret'
const base = 'https://status.example.com'
const outboxDb = () => {
	const db = new DatabaseSync(':memory:')
	const sql = {
		exec(query: string, ...values: Array<SQLInputValue>) {
			const rows = db.prepare(query).all(...values)
			return { toArray: () => rows }
		},
	} as unknown as SqlStorage
	const storage = {
		sql,
		transactionSync: <T>(run: () => T) => run(),
	} as DurableObjectStorage
	return { db, storage, sql }
}

test('durably deduplicates, isolates channel failure and caps retries without replaying healthy channels', async () => {
	const { sql, db } = outboxDb()
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const outbox = new OpsOutbox(sql)
	outbox.initialize()
	outbox.enqueue(page, now, 1)
	outbox.enqueue(page, now, 1)
	const deliver = vi.fn<
		typeof outbox.drain extends (n: number, callback: infer T) => Promise<void>
			? T
			: never
	>(async (channel) => {
		if (channel === 'discord') throw new Error('Provider unavailable')
		return 'delivered'
	})
	await outbox.drain(now, deliver)
	expect(deliver.mock.calls.map(([channel]) => channel).sort()).toEqual([
		'discord',
		'email',
		'push',
	])
	await outbox.drain(now + 60_000, deliver)
	await outbox.drain(now + 180_000, deliver)
	await outbox.drain(now + 360_000, deliver)
	expect(deliver.mock.calls.map(([channel]) => channel).sort()).toEqual([
		'discord',
		'discord',
		'discord',
		'email',
		'push',
	])
	outbox.enqueue({ ...page, id: 'another' }, now + 1, 1)
	expect(
		db
			.prepare(
				"SELECT channel FROM ops_pages WHERE id = 'another' ORDER BY channel",
			)
			.all(),
	).toEqual([{ channel: 'discord' }, { channel: 'push' }])
	expect(warn).toHaveBeenCalledWith('status-ops-page-capped', {
		source: 'status',
		channel: 'email',
	})
	warn.mockRestore()
})

test('recovery bypasses the cap for delivered openings even after pruning', async () => {
	const { sql } = outboxDb()
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const outbox = new OpsOutbox(sql)
	outbox.initialize()
	outbox.enqueue(page, now, 1)
	await outbox.drain(now, async (channel) =>
		channel === 'email' ? 'delivered' : 'unconfigured',
	)

	const later = now + 3 * 86_400_000
	outbox.prune(later)
	for (let i = 0; i < 20; i++) {
		outbox.enqueue({ ...page, id: `other:${i}` }, later, 1)
	}
	const recovery: OpsPage = {
		...page,
		id: 'recovery',
		kind: 'incident_resolved',
		openedPageId: page.id,
	}
	outbox.enqueue(recovery, later, 1)
	outbox.enqueue(recovery, later, 1)
	expect(
		sql.exec("SELECT channel FROM ops_pages WHERE id = 'recovery'").toArray(),
	).toEqual([{ channel: 'email' }])
	outbox.prune(later)
	expect(
		sql.exec('SELECT id FROM ops_pages WHERE id = ?', page.id).toArray(),
	).toEqual([])
	warn.mockRestore()
})

test.each([false, true])(
	'recovery replaces an undelivered opening with one summary at the cap (opening attempted: %s)',
	async (attempted) => {
		const { sql } = outboxDb()
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
		const outbox = new OpsOutbox(sql)
		outbox.initialize()
		const recovery: OpsPage = {
			...page,
			id: 'recovery',
			kind: 'incident_resolved',
			openedPageId: page.id,
			title: 'Resolved: App',
			body: 'The app has recovered.',
			severity: 'info',
		}
		outbox.enqueue(page, now, 1, ['email', 'discord'])
		if (attempted) {
			await outbox.drain(now, async (channel) =>
				channel === 'email' ? 'retry' : 'delivered',
			)
		}

		outbox.enqueue(recovery, now + 1, 1, ['email', 'discord'])
		outbox.enqueue(recovery, now + 1, 1, ['email', 'discord'])
		expect(warn).toHaveBeenCalledExactlyOnceWith('status-ops-page-capped', {
			source: 'status',
			channel: 'email',
		})
		warn.mockRestore()
		const deliver = vi.fn(async () => 'delivered' as const)
		await outbox.drain(now + 1, deliver)
		await outbox.drain(now + 180_000, deliver)
		expect(deliver).toHaveBeenCalledTimes(2)
		expect(deliver).toHaveBeenCalledWith('discord', recovery)
		expect(deliver).toHaveBeenCalledWith('email', recovery)
		expect(
			sql
				.exec(
					'SELECT channel, state FROM ops_pages WHERE id = ? ORDER BY channel',
					page.id,
				)
				.toArray(),
		).toEqual([
			{ channel: 'discord', state: attempted ? 'closed' : 'cancelled' },
			{ channel: 'email', state: 'cancelled' },
		])
	},
)

test('an opening that fails in flight after recovery cannot queue another attempt', async () => {
	const { sql } = outboxDb()
	const outbox = new OpsOutbox(sql)
	outbox.initialize()
	outbox.enqueue(page, now, 1, ['email'])
	const result = Promise.withResolvers<'retry'>()
	const deliverOpening = vi.fn(() => result.promise)
	const opening = outbox.drain(now, deliverOpening)
	expect(deliverOpening).toHaveBeenCalledWith('email', page)

	const recovery: OpsPage = {
		...page,
		id: 'recovery',
		kind: 'incident_resolved',
		openedPageId: page.id,
	}
	outbox.enqueue(recovery, now + 1, 1, ['email'])
	result.resolve('retry')
	await opening
	const deliver = vi.fn(async () => 'delivered' as const)
	await outbox.drain(now + 180_000, deliver)
	expect(deliver.mock.calls).toEqual([['email', recovery]])
})

test('Discord and email send to providers directly, and mentions cannot page extra people', async () => {
	const fetcher = vi
		.fn<typeof fetch>()
		.mockImplementation(async (request) =>
			String(request).includes('discord.com')
				? new Response(null, { status: 200 })
				: Response.json({ success: true }),
		)
	const input = {
		page: { ...page, body: '@everyone <script>' },
		env: {
			PRIMARY_ORIGIN: 'https://kody.codes',
			ALERT_EMAIL_TO: 'ops@example.com',
			ALERT_EMAIL_FROM: 'status@example.com',
			CLOUDFLARE_ACCOUNT_ID: 'account',
			CLOUDFLARE_API_TOKEN: 'test-api-token',
			STATUS_OPS_DISCORD_CHANNEL_ID: '1578064407664263269',
			STATUS_OPS_DISCORD_BOT_TOKEN: 'test-bot',
		},
		getSubscriptions: () => [],
		removeSubscription: () => {},
		fetcher,
	} as const
	expect(await deliverOpsChannel({ ...input, channel: 'discord' })).toBe(
		'delivered',
	)
	expect(await deliverOpsChannel({ ...input, channel: 'email' })).toBe(
		'delivered',
	)
	expect(fetcher.mock.calls[0]?.[0]).toBe(
		'https://discord.com/api/v10/channels/1578064407664263269/messages',
	)
	expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
		allowed_mentions: { parse: [] },
	})
	expect(String(fetcher.mock.calls[1]?.[0])).toBe(
		'https://api.cloudflare.com/client/v4/accounts/account/email/sending/send',
	)
	expect(String(fetcher.mock.calls[1]?.[1]?.body)).toContain('&lt;script&gt;')
	expect(fetcher.mock.calls.map(([, init]) => init?.redirect)).toEqual([
		'manual',
		'manual',
	])
})

test.each([
	['incident_opened', 'manual:1:create', '# Recovery\n\n**Service restored.**'],
	[
		'incident_opened',
		'probe:app:opened',
		'# Recovery\n\n**Service restored.**',
	],
	[
		'incident_resolved',
		'probe:app:resolved',
		'# Recovery\n\n**Service restored.**',
	],
	[
		'incident_reminder',
		'reminder:today',
		`# Recovery\n\n**Service restored.**\n\nStatus page: ${page.url}`,
	],
	['sentry', 'sentry:app', '# Recovery\n\n**Service restored.**'],
] as const)('styles %s operator email (%s)', async (kind, id, body) => {
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValue(Response.json({ success: true }))
	const result = await deliverOpsChannel({
		channel: 'email',
		page: { ...page, kind, id, body, title: '[kody status] Incident: Fixture' },
		env: {
			PRIMARY_ORIGIN: 'https://kody.codes',
			ALERT_EMAIL_TO: 'ops@example.com',
			ALERT_EMAIL_FROM: 'status@example.com',
			CLOUDFLARE_ACCOUNT_ID: 'account',
			CLOUDFLARE_API_TOKEN: 'test-api-token',
		},
		getSubscriptions: () => [],
		removeSubscription: () => {},
		fetcher,
	})
	const email = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))
	expect(result).toBe('delivered')
	expect(email.subject).toBe('Incident: Fixture')
	expect(email.html).toContain('class="kody-card"')
	expect(email.html).toMatch(/<h1[^>]*>Recovery<\/h1>/)
	expect(email.html).toContain(`href="${page.url}"`)
	expect(email.html).not.toMatch(/<pre\b|# Recovery/)
	expect(email.text).toContain('Recovery\n\nService restored.')
	expect(email.text).not.toContain('# Recovery')
	expect(email.text.split(page.url)).toHaveLength(2)
})

test('Sentry verifies raw bytes, handles issue and metric alerts, ignores other resources, and bounds input', async () => {
	const notify = vi.fn(async (_page: OpsPage) => {})
	const event = {
		action: 'triggered',
		data: {
			event: {
				event_id: 'event-1',
				title: 'Problem',
				level: 'error',
				web_url: 'https://kody.sentry.io/issues/1/',
				extra: { private: 'omit this' },
			},
		},
	}
	const raw = JSON.stringify(event, null, 2)
	const signature = await statusHmac(secret, new TextEncoder().encode(raw))
	const request = (body: string, resource: string) =>
		new Request(base, {
			method: 'POST',
			body,
			headers: {
				'sentry-hook-signature': signature,
				'sentry-hook-resource': resource,
			},
		})
	expect(
		(await handleSentryAlert(request(raw + ' ', 'event_alert'), secret, notify))
			.status,
	).toBe(401)
	expect(
		(
			await handleSentryAlert(
				request('a'.repeat(300_000), 'event_alert'),
				secret,
				notify,
			)
		).status,
	).toBe(413)
	expect(
		(await handleSentryAlert(request(raw, 'unsupported'), secret, notify))
			.status,
	).toBe(200)
	expect(notify).not.toHaveBeenCalled()
	expect(
		(await handleSentryAlert(request(raw, 'event_alert'), secret, notify))
			.status,
	).toBe(200)
	expect(notify.mock.calls[0]?.[0]).toMatchObject({
		kind: 'sentry',
		title: '[Sentry] Problem',
		url: 'https://kody.sentry.io/issues/1/',
	})
	expect(JSON.stringify(notify.mock.calls[0])).not.toContain('omit this')
	expect(
		parseSentryAlert('metric_alert', {
			action: 'critical',
			data: {
				metric_alert: {
					id: 8,
					alert_rule: { name: 'High latency' },
					web_url: 'https://untrusted.example.com/',
				},
			},
		}),
	).toMatchObject({
		severity: 'critical',
		title: '[Sentry] High latency',
		url: 'https://sentry.io/',
	})
})

test('a status-page push proof is single-use and enrollment never needs the main worker', async () => {
	const { storage } = outboxDb()
	const subscriptions = new OpsSubscriptions(storage)
	subscriptions.initialize()
	const key = new Uint8Array(32)
	key[31] = 1
	const env = {
		STATUS_INCIDENT_EVENT_SECRET: secret,
		VAPID_PRIVATE_KEY: base64UrlEncode(key),
	}
	const endpoint = 'https://fcm.googleapis.com/fcm/send/example'
	const valid = await mintStatusPushProof(secret)
	const expired = await mintStatusPushProof(secret, Date.now() - 10 * 60_000)
	const change = async (proof: string, action = 'subscribe') =>
		handleOpsSubscriptions({
			env,
			request: new Request(base, {
				method: 'POST',
				headers: { Authorization: `Bearer ${proof}` },
				body: JSON.stringify({
					action,
					endpoint,
					p256dh: 'a'.repeat(87),
					auth: 'a'.repeat(22),
				}),
			}),
			change: async (input) => subscriptions.change(input, Date.now()),
		})
	expect((await change(expired.proof)).status).toBe(401)
	expect((await change(valid.proof)).status).toBe(204)
	expect(subscriptions.list()).toHaveLength(1)
	expect((await change(valid.proof)).status).toBe(401)
	expect(
		(await change((await mintStatusPushProof(secret)).proof, 'unsubscribe'))
			.status,
	).toBe(204)
	expect(subscriptions.list()).toEqual([])
})
