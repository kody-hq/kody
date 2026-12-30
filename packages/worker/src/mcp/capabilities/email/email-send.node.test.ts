import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { ErrorEvent } from '@sentry/cloudflare'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { filterSentryEvent } from '#worker/sentry-options.ts'

const mocks = vi.hoisted(() => ({
	sendOutboundEmail: vi.fn(),
	captureException: vi.fn(),
}))

vi.mock('@sentry/cloudflare', () => ({
	isInitialized: () => true,
	getClient: () => ({
		getOptions: () => ({ dsn: 'https://email@example.com/1' }),
	}),
	withScope: (run: (scope: unknown) => void) =>
		run({
			setLevel: vi.fn(),
			setUser: vi.fn(),
			setTag: vi.fn(),
			setContext: vi.fn(),
		}),
	captureException: mocks.captureException,
	captureMessage: vi.fn(),
}))

vi.mock('#worker/email/outbound.ts', () => ({
	maxOutboundEmailAttachments: 10,
	sendOutboundEmail: mocks.sendOutboundEmail,
}))

const { emailSendCapability } = await import('./email-send.ts')

function createContext(options: { emailVerifiedAt?: string | null } = {}) {
	const emailVerifiedAt =
		options.emailVerifiedAt === undefined
			? '2026-01-01T00:00:00.000Z'
			: options.emailVerifiedAt
	return {
		env: {
			APP_DB: {
				prepare: () => ({
					bind: () => ({
						first: async () => ({ email_verified_at: emailVerifiedAt }),
					}),
				}),
			},
		} as unknown as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored('user-1'),
				email: 'user@example.com',
				displayName: 'User Example',
			},
		}),
	}
}

function sentMessage(id = 'outbound-1') {
	return {
		id,
		direction: 'outbound',
		inboxId: 'inbox-1',
		threadId: 'thread-1',
		fromAddress: 'user@heykody.dev',
		envelopeFrom: 'user@heykody.dev',
		toAddresses: ['user@example.com'],
		subject: 'Hello',
		messageIdHeader: '<outbound@heykody.dev>',
		processingStatus: 'sent',
		classification: 'accepted',
		classificationReason: null,
		archivedAt: null,
		providerMessageId: 'provider-1',
		deliveryStatus: null,
		deliveryStatusAt: null,
		error: null,
		receivedAt: null,
		sentAt: '2026-05-13T07:30:16.000Z',
		createdAt: '2026-05-13T07:30:16.000Z',
		updatedAt: '2026-05-13T07:30:16.000Z',
	}
}

test('emailSend forwards optional attachments and rejects invalid attachment shapes', async () => {
	mocks.sendOutboundEmail.mockResolvedValue({
		status: 'sent',
		error: null,
		providerMessageId: 'provider-1',
		message: sentMessage(),
	})

	const withoutAttachments = await emailSendCapability.handler(
		{
			subject: 'Hello',
			text: 'Body',
		},
		createContext(),
	)
	expect(withoutAttachments).toMatchObject({
		provider_message_id: 'provider-1',
		status: 'sent',
		error: null,
		message: { id: 'outbound-1', subject: 'Hello' },
	})
	expect(mocks.sendOutboundEmail).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-1'),
			actorPersonId: personIdFromStored('user-1'),
			accountEmail: 'user@example.com',
			recipientPolicy: 'self',
			to: null,
			subject: 'Hello',
			text: 'Body',
			html: null,
			replyTo: null,
			attachments: undefined,
		}),
	)

	await emailSendCapability.handler(
		{
			to: ['user@example.com', 'phone@example.com'],
			subject: 'Report',
			text: 'Report attached.',
			attachments: [
				{
					filename: 'report.csv',
					content_type: 'text/csv',
					content_base64: 'bmFtZSx0b3RhbA==',
				},
			],
		},
		createContext(),
	)
	expect(mocks.sendOutboundEmail).toHaveBeenLastCalledWith(
		expect.objectContaining({
			recipientPolicy: 'self',
			to: ['user@example.com', 'phone@example.com'],
			attachments: [
				{
					filename: 'report.csv',
					contentType: 'text/csv',
					contentBase64: 'bmFtZSx0b3RhbA==',
				},
			],
		}),
	)

	const invalidAttachmentLists = [
		[{ content_type: 'text/plain', content_base64: 'aGVsbG8=' }],
		[],
		Array.from({ length: 11 }, (_, index) => ({
			filename: `file-${index}.txt`,
			content_type: 'text/plain',
			content_base64: 'aGVsbG8=',
		})),
	]
	for (const attachments of invalidAttachmentLists) {
		const error = await emailSendCapability
			.handler(
				{ subject: 'Hello', text: 'Body', attachments } as never,
				createContext(),
			)
			.catch((caught: unknown) => caught)
		expect(error).toBeInstanceOf(McpCallerError)
		expect((error as Error).message).toContain(
			'Invalid input for capability "emailSend"',
		)
	}

	expect(mocks.sendOutboundEmail).toHaveBeenCalledTimes(2)
})

test('emailSend forwards an explicit from alias to the outbound sender', async () => {
	mocks.sendOutboundEmail.mockResolvedValue({
		status: 'sent',
		error: null,
		providerMessageId: 'provider-2',
		message: sentMessage('outbound-2'),
	})
	await emailSendCapability.handler(
		{
			subject: 'Hello',
			text: 'Body',
			from: 'examplebot+support@inbox.kody.codes',
		},
		createContext(),
	)
	expect(mocks.sendOutboundEmail).toHaveBeenLastCalledWith(
		expect.objectContaining({
			recipientPolicy: 'self',
			from: 'examplebot+support@inbox.kody.codes',
			replyTo: null,
		}),
	)
})

function sentryEventFor(error: Error) {
	const event = {
		exception: { values: [{ type: error.name, value: error.message }] },
	} as ErrorEvent
	return filterSentryEvent(event, { originalException: error })
}

test('emailSend by an unverified account is a caller error kept off Sentry', async () => {
	mocks.sendOutboundEmail.mockClear()
	mocks.captureException.mockClear()
	const error = await emailSendCapability
		.handler(
			{ subject: 'Daily triage', text: 'Body' },
			createContext({ emailVerifiedAt: null }),
		)
		.catch((caught: unknown) => caught)
	expect(error).toBeInstanceOf(McpCallerError)
	expect((error as Error).message).toBe(
		'Account email is not verified. Open the verification link sent to your account email, or resend it from /pending-verification or /account.',
	)
	expect(sentryEventFor(error as Error)).toBeNull()
	expect(mocks.captureException).not.toHaveBeenCalled()
	expect(mocks.sendOutboundEmail).not.toHaveBeenCalled()
})

test('emailSend platform failures still reach Sentry', async () => {
	mocks.captureException.mockClear()
	const platformFailure = new Error('Mailbox RPC failed.')
	mocks.sendOutboundEmail.mockRejectedValueOnce(platformFailure)
	const error = await emailSendCapability
		.handler({ subject: 'Daily triage', text: 'Body' }, createContext())
		.catch((caught: unknown) => caught)
	expect(error).toBe(platformFailure)
	expect(sentryEventFor(platformFailure)).not.toBeNull()
	expect(mocks.captureException).toHaveBeenCalledWith(platformFailure)
})

function teamOrgScheduledRunContext(options: {
	enablerVerifiedAt: string | null
}) {
	const teamOrgId = ownerIdFromStored('org-team')
	const enablerId = personIdFromStored('person-owner')
	const enabler = {
		id: 7,
		email: 'owner@example.com',
		username: 'owner',
		display_name: 'Owner',
		stable_user_id: enablerId,
		personal_org_id: 'org-owner-personal',
		suspended_at: null,
		deleting_at: null,
		deleted_at: null,
		email_verified_at: options.enablerVerifiedAt,
	}
	const db = {
		prepare: (sql: string) => ({
			bind: (...values: Array<unknown>) => {
				const row =
					/FROM users/.test(sql) && values.includes(enablerId) ? enabler : null
				return {
					first: async () => row,
					all: async () => ({ results: row ? [row] : [] }),
				}
			},
		}),
		batch: (statements: Array<{ all: () => Promise<unknown> }>) =>
			Promise.all(statements.map((statement) => statement.all())),
	}
	// The shape `resolveJobRuntimeCallerContext` builds for a team-org tick:
	// the MCP user is the org's identity, the enablement names the person.
	return {
		teamOrgId,
		enablerId,
		ctx: {
			env: { APP_DB: db } as unknown as Env,
			callerContext: createMcpCallerContext({
				source: {
					kind: 'schedule',
					jobId: 'job-1',
					enablement: {
						id: 'enablement-1',
						enabler: { userId: enablerId },
						role: 'owner',
					},
				},
				baseUrl: 'https://example.com',
				executionOrigin: 'background',
				user: {
					userId: personIdFromStored('org-team'),
					email: '',
					username: 'team',
					displayName: 'Team',
				},
				orgBinding: { org: { id: teamOrgId, slug: 'team' }, role: 'owner' },
			}),
		},
	}
}

test('a team-org scheduled run sends as its verified enabler into the team mailbox', async () => {
	mocks.sendOutboundEmail.mockReset()
	mocks.sendOutboundEmail.mockResolvedValue({
		status: 'sent',
		error: null,
		providerMessageId: 'provider-1',
		message: sentMessage(),
	})
	const { ctx, teamOrgId, enablerId } = teamOrgScheduledRunContext({
		enablerVerifiedAt: '2026-01-01T00:00:00.000Z',
	})

	await emailSendCapability.handler({ subject: 'Digest', text: 'Body' }, ctx)

	expect(mocks.sendOutboundEmail).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: teamOrgId,
			actorPersonId: enablerId,
			accountEmail: 'owner@example.com',
			recipientPolicy: 'self',
		}),
	)
})

test('a team-org scheduled run refuses to send when its enabler is unverified', async () => {
	mocks.sendOutboundEmail.mockReset()
	const { ctx } = teamOrgScheduledRunContext({ enablerVerifiedAt: null })

	const error = await emailSendCapability
		.handler({ subject: 'Digest', text: 'Body' }, ctx)
		.catch((caught: unknown) => caught)

	expect(error).toBeInstanceOf(McpCallerError)
	expect(String(error)).toContain('Account email is not verified')
	expect(mocks.sendOutboundEmail).not.toHaveBeenCalled()
})
