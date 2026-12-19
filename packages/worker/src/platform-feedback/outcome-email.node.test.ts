import { expect, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import type * as CloudflareEmail from '#app/email/cloudflare-email.ts'
import { serializePlatformFeedbackReopenHistory } from './resolution.ts'
import type { PlatformFeedbackRecord } from './types.ts'

const sendCloudflareEmail = vi.fn<typeof CloudflareEmail.sendCloudflareEmail>(
	async () => ({ ok: true }),
)

vi.mock('#app/email/cloudflare-email.ts', () => ({
	sendCloudflareEmail: (
		...args: Parameters<typeof CloudflareEmail.sendCloudflareEmail>
	) => sendCloudflareEmail(...args),
}))

const {
	platformFeedbackOutcomeEmailKvKey,
	sendPlatformFeedbackOutcomeEmail,
	shouldSendPlatformFeedbackOutcomeEmail,
} = await import('./outcome-email.ts')

const outcomeEmailClaimTtlSeconds = 30 * 24 * 60 * 60

const feedback: PlatformFeedbackRecord = {
	id: 'feedback-1',
	submitterUserId: 'user-1',
	submitterUsername: 'user-1-name',
	submitterEmail: 'user-1@example.com',
	category: 'friction',
	summary: '</p><script>alert(1)</script>Setup is confusing',
	details: 'The setup flow does not explain the next action.',
	status: 'resolved',
	reviewedByUserId: 'admin-1',
	reviewedAt: '2026-07-19T01:00:00.000Z',
	adminNote: 'platform-feedback-triage shipped: do not mail this',
	resolutionNote: null,
	resolutionPrUrls: [],
	resolutionHistory: [],
	reopenHistory: [],
	createdAt: '2026-07-19T00:00:00.000Z',
	updatedAt: '2026-07-19T01:00:00.000Z',
}

type SentEmail = {
	to: string
	from: string
	subject: string
	html: string
	text: string
	headers?: Record<string, string>
}

function createKv(order?: Array<string>) {
	const store = new Map<string, string>()
	const puts: Array<{ key: string; options?: { expirationTtl?: number } }> = []
	const kv = {
		get: async (key: string) => store.get(key) ?? null,
		async put(
			key: string,
			value: string,
			options?: { expirationTtl?: number },
		) {
			order?.push('put')
			puts.push({ key, options })
			store.set(key, value)
		},
		delete: async (key: string) => void store.delete(key),
	} as unknown as KVNamespace
	return { kv, store, puts }
}

function createUserDb(
	row: {
		email?: string
		email_verified_at?: string | null
		suspended_at?: string | null
		email_outbound_paused_at?: string | null
	} | null,
	options?: {
		acknowledgementMessageId?: string | null
		onThreadRead?: () => void
		readFeedback?: () => PlatformFeedbackRecord | null
	},
) {
	return {
		prepare: (sql: string) => ({
			bind: () => ({
				first: async () => {
					if (sql.includes('acknowledgement_message_id')) {
						options?.onThreadRead?.()
						return {
							acknowledgement_message_id:
								options?.acknowledgementMessageId ?? null,
						}
					}
					if (sql.includes('FROM platform_feedback')) {
						const current = options?.readFeedback
							? options.readFeedback()
							: feedback
						return (
							current && {
								id: current.id,
								status: current.status,
								admin_note: current.adminNote,
								resolution_note: current.resolutionNote,
								resolution_pr_urls: JSON.stringify(current.resolutionPrUrls),
								reopen_history: serializePlatformFeedbackReopenHistory(
									current.reopenHistory,
								),
							}
						)
					}
					return (
						row && {
							email: row.email ?? 'ada@example.com',
							email_verified_at: row.email_verified_at ?? null,
							suspended_at: row.suspended_at ?? null,
							email_outbound_paused_at: row.email_outbound_paused_at ?? null,
						}
					)
				},
			}),
		}),
	} as unknown as D1Database
}

function createEnv(input?: { kv?: KVNamespace; db?: D1Database }) {
	return {
		APP_BASE_URL: 'https://kody.codes/',
		CLOUDFLARE_ACCOUNT_ID: 'acct',
		CLOUDFLARE_API_TOKEN: 'token',
		BUNDLE_ARTIFACTS_KV: input?.kv,
		APP_DB: input?.db ?? createUserDb({}),
	} as unknown as Env
}

function send(
	env: Env,
	input: {
		id?: string
		status?: 'resolved' | 'dismissed'
		userMessage?: string
		followUpVersion?: string
	} = {},
) {
	const {
		id = feedback.id,
		status = 'resolved',
		userMessage,
		followUpVersion,
	} = input
	return sendPlatformFeedbackOutcomeEmail({
		env,
		feedback: { ...feedback, id, status },
		status,
		...(userMessage ? { userMessage } : {}),
		...(followUpVersion ? { followUpVersion } : {}),
	})
}

function lastSentEmail() {
	return sendCloudflareEmail.mock.lastCall?.[1] as SentEmail
}

function claimKey(feedbackId: string) {
	return platformFeedbackOutcomeEmailKvKey({ feedbackId, status: 'resolved' })
}

test('platform feedback outcome emails send once per terminal status, escape summaries, and skip unsafe recipients', async () => {
	sendCloudflareEmail.mockReset()
	sendCloudflareEmail.mockResolvedValue({ ok: true })

	const shouldSendCases = [
		{ didChangeStatus: true, status: 'triaged' as const, expected: false },
		{ didChangeStatus: false, status: 'resolved' as const, expected: false },
		{ didChangeStatus: true, status: 'resolved' as const, expected: true },
	]
	expect(
		shouldSendCases.filter(
			({ expected, ...input }) =>
				shouldSendPlatformFeedbackOutcomeEmail(input) !== expected,
		),
	).toEqual([])

	expect(await send(createEnv())).toMatchObject({ sent: false })
	expect(sendCloudflareEmail).not.toHaveBeenCalled()

	const { kv, store, puts } = createKv()
	let current = feedback
	const env = createEnv({
		kv,
		db: createUserDb({}, { readFeedback: () => current }),
	})
	expect(await send(env)).toEqual({ sent: true })
	expect(sendCloudflareEmail).toHaveBeenCalledTimes(1)
	const resolvedEmail = lastSentEmail()
	expect(resolvedEmail.to).toBe('ada@example.com')
	expect(resolvedEmail.from).toBe('kody@kody.codes')
	expect(resolvedEmail.subject).toBe('Re: Kody feedback (ref feedback-1)')
	expect(resolvedEmail.headers).toBeUndefined()
	expect(resolvedEmail.html).not.toContain('<script>')
	expect(resolvedEmail.html).toContain(
		'&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;Setup is confusing',
	)
	expect(resolvedEmail.html).not.toContain(feedback.details)
	expect(resolvedEmail.html).not.toContain('platform-feedback-triage shipped')
	expect(store.get(claimKey('feedback-1'))).toBeTruthy()
	expect(puts[0]?.options?.expirationTtl).toBe(outcomeEmailClaimTtlSeconds)

	const userMessage = 'We shipped a clearer setup path.'
	sendCloudflareEmail.mockClear()
	expect(await send(env, { userMessage })).toEqual({
		sent: false,
		reason: 'already_sent',
	})
	expect(sendCloudflareEmail).not.toHaveBeenCalled()

	const followUp = { userMessage: 'Follow-up note.', followUpVersion: 'v2' }
	current = { ...feedback, resolutionNote: followUp.userMessage }
	expect(await send(env, followUp)).toEqual({ sent: true })
	expect(lastSentEmail().subject).toBe(resolvedEmail.subject)
	expect(lastSentEmail().text).toContain('Follow-up note.')
	expect(await send(env, followUp)).toEqual({
		sent: false,
		reason: 'already_sent',
	})
	sendCloudflareEmail.mockClear()

	current = {
		...feedback,
		id: 'feedback-2',
		status: 'dismissed',
		resolutionNote: userMessage,
	}
	expect(
		await send(env, { id: 'feedback-2', status: 'dismissed', userMessage }),
	).toEqual({ sent: true })
	const dismissedEmail = lastSentEmail()
	expect(dismissedEmail.subject).toBe('Re: Kody feedback (ref feedback-2)')
	expect(dismissedEmail.headers).toBeUndefined()
	expect(dismissedEmail.html).toContain(userMessage)
	expect(dismissedEmail.text).toContain(userMessage)
	expect(dismissedEmail.html).toContain(
		'closed it without a product change this time',
	)

	const skippedRecipients = [
		{ id: 'feedback-no-user', row: null },
		{ id: 'feedback-no-email', row: { email: '' } },
		{
			id: 'feedback-paused',
			row: { email_outbound_paused_at: '2026-07-20T00:00:00.000Z' },
		},
		{
			id: 'feedback-suspended',
			row: { suspended_at: '2026-07-20T00:00:00.000Z' },
		},
	]
	for (const { id, row } of skippedRecipients) {
		expect(
			await send(createEnv({ kv, db: createUserDb(row) }), { id }),
		).toMatchObject({ sent: false })
	}
	expect(sendCloudflareEmail).toHaveBeenCalledTimes(1)
})

test('a fresh closure after a reopen gets its own claim while retries respect legacy claims', async () => {
	sendCloudflareEmail.mockReset()
	sendCloudflareEmail.mockResolvedValue({ ok: true })
	for (const status of ['resolved', 'dismissed'] as const) {
		const { kv, store } = createKv()
		let current: PlatformFeedbackRecord = { ...feedback, status }
		const env = createEnv({
			kv,
			db: createUserDb({}, { readFeedback: () => current }),
		})
		const legacy = `platform-feedback-outcome-email:v1:${feedback.id}:${status}`
		store.set(legacy, 'previous delivery')
		store.set(`${legacy}:follow-up:v1`, 'previous follow-up')
		expect(await send(env, { status })).toEqual({
			sent: false,
			reason: 'already_sent',
		})
		const reopenHistory: PlatformFeedbackRecord['reopenHistory'] = []
		for (const cycle of [1, 2]) {
			reopenHistory.push({
				fromStatus: status,
				toStatus: 'triaged',
				actorUserId: 'admin-1',
				note: 'Internal reopen reason',
				recordedAt: `2026-07-2${cycle}T12:00:00.000Z`,
			})
			const userMessage = `Updated outcome ${cycle}`
			current = {
				...feedback,
				status,
				reopenHistory,
				resolutionNote: userMessage,
			}
			const closure = {
				env,
				status,
				feedback: current,
				userMessage,
			}
			expect(await sendPlatformFeedbackOutcomeEmail(closure)).toEqual({
				sent: true,
			})
			expect(lastSentEmail().text).toContain(closure.userMessage)
			expect(lastSentEmail().text).not.toContain('Internal reopen reason')
			expect(await sendPlatformFeedbackOutcomeEmail(closure)).toEqual({
				sent: false,
				reason: 'already_sent',
			})
			expect(
				await sendPlatformFeedbackOutcomeEmail({
					...closure,
					followUpVersion: 'v1',
				}),
			).toEqual({ sent: false, reason: 'already_sent' })
		}
		expect(store.get(legacy)).toBe('previous delivery')
	}
	expect(sendCloudflareEmail).toHaveBeenCalledTimes(4)
})

const staleOutcomes: Array<{
	change: string
	update: Partial<PlatformFeedbackRecord> | null
	followUpVersion?: string
}> = [
	{ change: 'removed', update: null },
	{ change: 'reopened', update: { status: 'triaged' } },
	{
		change: 'closed again',
		update: {
			reopenHistory: [
				{
					fromStatus: 'resolved',
					toStatus: 'triaged',
					actorUserId: 'admin-1',
					note: 'Reopened before a second resolution',
					recordedAt: '2026-07-20T00:00:00.000Z',
				},
			],
		},
	},
	{
		change: 'edited note',
		update: { resolutionNote: 'New instructions' },
		followUpVersion: 'v2',
	},
	{
		change: 'edited URL',
		update: { resolutionPrUrls: ['https://github.com/kody-hq/kody/pull/11'] },
		followUpVersion: 'v2',
	},
]

test.each(staleOutcomes)(
	'feedback changed during thread lookup ($change) drops the stale email and releases its claim',
	async ({ update, followUpVersion }) => {
		sendCloudflareEmail.mockClear()
		const { kv, store } = createKv()
		const userMessage = 'Updated instructions'
		const prUrls = ['https://github.com/kody-hq/kody/pull/10']
		const original = {
			...feedback,
			resolutionNote: userMessage,
			resolutionPrUrls: prUrls,
		}
		let current: PlatformFeedbackRecord | null = original
		const db = createUserDb(
			{},
			{
				onThreadRead() {
					current = update ? { ...original, ...update } : null
				},
				readFeedback: () => current,
			},
		)
		expect(
			await sendPlatformFeedbackOutcomeEmail({
				env: createEnv({ kv, db }),
				feedback: original,
				status: 'resolved',
				userMessage,
				prUrls,
				followUpVersion,
			}),
		).toEqual({ sent: false, reason: 'status_mismatch' })
		expect(sendCloudflareEmail).not.toHaveBeenCalled()
		expect(store.size).toBe(0)
	},
)

test('an outcome read failure releases the claim and an internal edit permits retry', async () => {
	sendCloudflareEmail.mockReset()
	sendCloudflareEmail.mockResolvedValue({ ok: true })
	consoleWarn.mockImplementation(() => {})
	const { kv, store } = createKv()
	const readFeedback = vi
		.fn(() => ({ ...feedback, adminNote: 'Edited internally' }))
		.mockImplementationOnce(() => {
			throw new Error('D1 unavailable')
		})
	const env = createEnv({ kv, db: createUserDb({}, { readFeedback }) })
	expect(await send(env)).toEqual({ sent: false, reason: 'send_failed' })
	expect(store.size).toBe(0)
	expect(await send(env)).toEqual({ sent: true })
	expect(await send(env)).toEqual({ sent: false, reason: 'already_sent' })
	expect(readFeedback).toHaveBeenCalledTimes(2)
	expect(sendCloudflareEmail).toHaveBeenCalledOnce()
})

test('platform feedback outcome emails thread to the acknowledgement Message-ID when stored', async () => {
	sendCloudflareEmail.mockReset()
	sendCloudflareEmail.mockResolvedValue({ ok: true })
	const { kv } = createKv()
	const ackId = '<ack-feedback-thread@email.cf.example>'
	const env = createEnv({
		kv,
		db: createUserDb(
			{ email_verified_at: '2026-07-19T00:00:00.000Z' },
			{ acknowledgementMessageId: ackId },
		),
	})

	expect(await send(env, { id: 'feedback-threaded' })).toEqual({ sent: true })
	const threaded = lastSentEmail()
	expect(threaded.subject).toBe(`Re: Kody feedback: ${feedback.summary}`)
	expect(threaded.headers).toEqual({
		'In-Reply-To': ackId,
		References: ackId,
	})
	expect(threaded.html).toContain('We resolved your feedback')

	const unverifiedEnv = createEnv({
		kv,
		db: createUserDb({}, { acknowledgementMessageId: ackId }),
	})
	expect(await send(unverifiedEnv, { id: 'feedback-unverified' })).toEqual({
		sent: true,
	})
	const unverified = lastSentEmail()
	expect(unverified.subject).toBe('Re: Kody feedback (ref feedback-unverified)')
	expect(unverified.headers).toEqual(threaded.headers)
	expect(unverified.text).toContain(feedback.summary)
})

test('platform feedback outcome emails reserve the KV claim before sending and release it on send failure', async () => {
	const order: Array<string> = []
	const { kv, store } = createKv(order)
	sendCloudflareEmail.mockReset()
	sendCloudflareEmail.mockImplementation(async () => {
		order.push('send')
		throw new Error('smtp down')
	})
	consoleWarn.mockImplementation(() => {})

	expect(await send(createEnv({ kv }), { id: 'feedback-claim' })).toMatchObject(
		{ sent: false },
	)
	expect(order).toEqual(['put', 'send'])
	expect(consoleWarn).toHaveBeenCalledWith(
		'platform-feedback-outcome-email-send-failed',
		{
			feedbackId: 'feedback-claim',
			status: 'resolved',
			error: expect.any(Error),
		},
	)
	expect(store.get(claimKey('feedback-claim'))).toBeUndefined()
})
