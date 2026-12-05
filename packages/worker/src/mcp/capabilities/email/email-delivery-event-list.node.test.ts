import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'

const mocks = vi.hoisted(() => ({
	listOwnerEmailDeliveryEvents: vi.fn(),
}))

vi.mock('#worker/email/owner-email-reader.ts', () => ({
	listOwnerEmailDeliveryEvents: mocks.listOwnerEmailDeliveryEvents,
	getOwnerEmailMessageById: async () => ({ id: 'message-1', inboxId: null }),
}))

import { createEmailCapabilityTestDb } from '#worker/test-support/create-email-capability-db.ts'
import { seedActivatedPermissionCoverage } from '#worker/test-support/activated-permission-coverage.ts'

const { emailDeliveryEventListCapability } =
	await import('./email-delivery-event-list.ts')

async function createContext(
	options: Partial<Parameters<typeof createEmailCapabilityTestDb>[0]> = {},
) {
	const { db } = await createEmailCapabilityTestDb({
		userId: 'user-1',
		...options,
	})
	await seedActivatedPermissionCoverage(db, options.orgId ?? 'user-1')
	return {
		env: {
			APP_DB: db,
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

test('emailDeliveryEventList returns parsed events scoped to the signed-in user', async () => {
	mocks.listOwnerEmailDeliveryEvents.mockResolvedValueOnce([
		{
			id: 'event-1',
			messageId: 'message-1',
			userId: ownerIdFromStored('user-1'),
			inboxId: null,
			eventType: 'bounced',
			provider: 'cloudflare-email',
			providerMessageId: 'provider-1',
			providerEventId: 'provider-event-1',
			detailJson: JSON.stringify({
				delivery: { status: 'bounced', smtpStatusCode: '550' },
			}),
			createdAt: '2026-07-17T20:00:00.000Z',
		},
	])

	const context = await createContext()
	const result = await emailDeliveryEventListCapability.handler(
		{ message_id: 'message-1', event_type: 'bounced', limit: 10 },
		context,
	)

	expect(mocks.listOwnerEmailDeliveryEvents).toHaveBeenCalledWith({
		env: context.env,
		ownerId: ownerIdFromStored('user-1'),
		messageId: 'message-1',
		eventType: 'bounced',
		limit: 10,
	})
	expect(result.events).toEqual([
		{
			id: 'event-1',
			message_id: 'message-1',
			inbox_id: null,
			event_type: 'bounced',
			provider: 'cloudflare-email',
			provider_message_id: 'provider-1',
			provider_event_id: 'provider-event-1',
			detail: {
				delivery: { status: 'bounced', smtpStatusCode: '550' },
			},
			created_at: '2026-07-17T20:00:00.000Z',
		},
	])
})

test('emailDeliveryEventList forwards the readable inbox scope and the limit together', async () => {
	const context = await createContext({
		orgWideEmailGrant: false,
		inboxIds: ['inbox-1'],
	})
	mocks.listOwnerEmailDeliveryEvents.mockResolvedValueOnce([])
	await emailDeliveryEventListCapability.handler({ limit: 1 }, context)
	expect(mocks.listOwnerEmailDeliveryEvents).toHaveBeenLastCalledWith({
		env: context.env,
		ownerId: ownerIdFromStored('user-1'),
		messageId: null,
		eventType: null,
		limit: 1,
		inboxScope: { ids: ['inbox-default', 'inbox-1'], includeInboxless: true },
	})
})
