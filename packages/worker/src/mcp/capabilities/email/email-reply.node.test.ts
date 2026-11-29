import * as Effect from 'effect/Effect'
import { runEdge as runCapabilityEffect } from '@kody-internal/shared/effect/edge.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'

const mocks = vi.hoisted(() => ({
	getMessage: vi.fn(),
	sendOutboundEmail: vi.fn(),
}))

vi.mock('#worker/email/mailbox-client.ts', () => ({
	mailboxRpc: () => ({ getMessage: mocks.getMessage }),
}))

vi.mock('#worker/email/outbound.ts', () => ({
	maxOutboundEmailAttachments: 10,
	sendOutboundEmail: mocks.sendOutboundEmail,
}))

const { emailReplyCapability } = await import('./email-reply.ts')

function createUsersDb(emailVerifiedAt: string | null) {
	return {
		prepare: () => ({
			bind: () => ({
				first: async () => ({ email_verified_at: emailVerifiedAt }),
			}),
		}),
	} as unknown as D1Database
}

function createContext(options: { emailVerifiedAt?: string | null } = {}) {
	return {
		env: {
			APP_DB: createUsersDb(
				options.emailVerifiedAt === undefined
					? '2026-01-01T00:00:00.000Z'
					: options.emailVerifiedAt,
			),
		} as Env,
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

const inboundMessage = {
	id: 'inbound-1',
	subject: 'Hello',
	fromAddress: 'sender@example.com',
	envelopeFrom: null,
	replyToAddresses: [],
	messageIdHeader: '<inbound@example.com>',
	references: [],
	threadId: 'thread-1',
	inboxId: 'inbox-1',
}

function outboundMessage(overrides: Record<string, unknown>) {
	return {
		direction: 'outbound',
		inboxId: 'inbox-1',
		threadId: 'thread-1',
		fromAddress: 'user@heykody.dev',
		envelopeFrom: 'user@heykody.dev',
		toAddresses: ['sender@example.com'],
		ccAddresses: [],
		subject: 'Re: Hello',
		messageIdHeader: '<outbound@heykody.dev>',
		classification: 'accepted',
		classificationReason: null,
		archivedAt: null,
		providerMessageId: null,
		error: null,
		receivedAt: null,
		sentAt: null,
		createdAt: '2026-05-13T07:30:16.000Z',
		updatedAt: '2026-05-13T07:30:16.000Z',
		...overrides,
	}
}

test('emailReply gates unverified accounts, surfaces failed delivery, and forwards attachments', async () => {
	await expect(
		runCapabilityEffect(
			emailReplyCapability.handler(
				{
					message_id: 'inbound-1',
					from: 'kody@heykody.dev',
					text: 'Reply body',
				},
				createContext({ emailVerifiedAt: null }),
			),
		),
	).rejects.toThrow(/Account email is not verified/)
	expect(mocks.sendOutboundEmail).not.toHaveBeenCalled()

	mocks.getMessage.mockResolvedValue(inboundMessage)
	mocks.sendOutboundEmail.mockReturnValue(
		Effect.succeed({
			status: 'failed',
			error: 'Invalid email address: Invalid input',
			providerMessageId: null,
			message: outboundMessage({
				id: 'outbound-1',
				processingStatus: 'failed',
				error: 'Invalid email address: Invalid input',
			}),
		}),
	)

	await expect(
		runCapabilityEffect(
			emailReplyCapability.handler(
				{
					message_id: 'inbound-1',
					text: 'Reply body',
				},
				createContext(),
			),
		),
	).rejects.toThrow(
		'Email reply delivery failed: Invalid email address: Invalid input',
	)
	expect(mocks.sendOutboundEmail).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-1'),
			actorPersonId: personIdFromStored('user-1'),
			accountEmail: 'user@example.com',
			recipientPolicy: 'reply',
			replyToMessageId: 'inbound-1',
			subject: 'Re: Hello',
			inReplyToHeader: '<inbound@example.com>',
			threadId: 'thread-1',
			inboxId: 'inbox-1',
		}),
	)

	mocks.sendOutboundEmail.mockReturnValue(
		Effect.succeed({
			status: 'sent',
			error: null,
			providerMessageId: 'provider-1',
			message: outboundMessage({
				id: 'outbound-2',
				processingStatus: 'sent',
				providerMessageId: 'provider-1',
				sentAt: '2026-05-13T07:30:16.000Z',
			}),
		}),
	)

	await runCapabilityEffect(
		emailReplyCapability.handler(
			{
				message_id: 'inbound-1',
				text: 'Reply body',
				attachments: [
					{
						filename: 'notes.txt',
						content_type: 'text/plain',
						content_base64: 'aGVsbG8=',
					},
				],
			},
			createContext(),
		),
	)
	expect(mocks.sendOutboundEmail).toHaveBeenLastCalledWith(
		expect.objectContaining({
			recipientPolicy: 'reply',
			replyToMessageId: 'inbound-1',
			attachments: [
				{
					filename: 'notes.txt',
					contentType: 'text/plain',
					contentBase64: 'aGVsbG8=',
				},
			],
		}),
	)
})

test('emailReply forwards an explicit from alias and dedupes References', async () => {
	mocks.getMessage.mockResolvedValue({
		...inboundMessage,
		references: ['<root@example.com>', '<inbound@example.com>'],
	})
	mocks.sendOutboundEmail.mockReturnValue(
		Effect.succeed({
			status: 'sent',
			error: null,
			providerMessageId: 'provider-3',
			message: outboundMessage({
				id: 'outbound-3',
				processingStatus: 'sent',
				providerMessageId: 'provider-3',
				sentAt: '2026-05-13T07:30:16.000Z',
			}),
		}),
	)
	await runCapabilityEffect(
		emailReplyCapability.handler(
			{
				message_id: 'inbound-1',
				text: 'Reply body',
				from: 'examplebot+support@inbox.kody.codes',
			},
			createContext(),
		),
	)
	expect(mocks.sendOutboundEmail).toHaveBeenLastCalledWith(
		expect.objectContaining({
			recipientPolicy: 'reply',
			from: 'examplebot+support@inbox.kody.codes',
			inReplyToHeader: '<inbound@example.com>',
			references: ['<root@example.com>', '<inbound@example.com>'],
		}),
	)

	// Omitted from defers to the alias the original was sent to.
	await runCapabilityEffect(
		emailReplyCapability.handler(
			{ message_id: 'inbound-1', text: 'Reply body' },
			createContext(),
		),
	)
	expect(mocks.sendOutboundEmail).toHaveBeenLastCalledWith(
		expect.objectContaining({ from: null }),
	)
})

test('emailReply reply_all forwards drop_recipients and returns the recorded Cc', async () => {
	mocks.getMessage.mockResolvedValue(inboundMessage)
	mocks.sendOutboundEmail.mockReturnValue(
		Effect.succeed({
			status: 'sent',
			error: null,
			providerMessageId: 'provider-4',
			message: outboundMessage({
				id: 'outbound-4',
				toAddresses: ['sender@example.com', 'dan@example.com'],
				ccAddresses: ['carol@example.com'],
				processingStatus: 'sent',
				providerMessageId: 'provider-4',
				sentAt: '2026-05-13T07:30:16.000Z',
			}),
		}),
	)
	const result = await runCapabilityEffect(
		emailReplyCapability.handler(
			{
				message_id: 'inbound-1',
				text: 'Reply body',
				reply_all: true,
				drop_recipients: ['erin@example.com'],
			},
			createContext(),
		),
	)
	expect(mocks.sendOutboundEmail).toHaveBeenLastCalledWith(
		expect.objectContaining({
			recipientPolicy: 'reply',
			replyAll: { dropRecipients: ['erin@example.com'] },
		}),
	)
	expect(result).toMatchObject({
		to_addresses: ['sender@example.com', 'dan@example.com'],
		cc_addresses: ['carol@example.com'],
	})

	await runCapabilityEffect(
		emailReplyCapability.handler(
			{ message_id: 'inbound-1', text: 'Reply body' },
			createContext(),
		),
	)
	expect(mocks.sendOutboundEmail).toHaveBeenLastCalledWith(
		expect.objectContaining({ replyAll: null }),
	)
})

test('emailReply input refuses caller recipients and Bcc, and drop_recipients without reply_all', async () => {
	mocks.getMessage.mockResolvedValue(inboundMessage)
	mocks.sendOutboundEmail.mockClear()
	for (const key of ['to', 'cc', 'bcc']) {
		await expect(
			runCapabilityEffect(
				emailReplyCapability.handler(
					{
						message_id: 'inbound-1',
						text: 'Reply body',
						reply_all: true,
						[key]: ['eve@example.com'],
					} as never,
					createContext(),
				),
			),
		).rejects.toThrow(
			/recipients come only from the stored message, and Bcc is never used/,
		)
	}
	await expect(
		runCapabilityEffect(
			emailReplyCapability.handler(
				{
					message_id: 'inbound-1',
					text: 'Reply body',
					drop_recipients: ['dan@example.com'],
				},
				createContext(),
			),
		),
	).rejects.toThrow(/drop_recipients only applies with reply_all: true/)
	expect(mocks.sendOutboundEmail).not.toHaveBeenCalled()
})
