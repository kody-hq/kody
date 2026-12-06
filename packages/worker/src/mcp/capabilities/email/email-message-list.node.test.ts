import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'

const mocks = vi.hoisted(() => ({
	listOwnerEmailMessages: vi.fn(),
}))

vi.mock('#worker/email/owner-email-reader.ts', () => ({
	listOwnerEmailMessages: mocks.listOwnerEmailMessages,
}))

import { createEmailCapabilityTestDb } from '#worker/test-support/create-email-capability-db.ts'

const { emailMessageListCapability } = await import('./email-message-list.ts')

async function createContext() {
	const { db } = await createEmailCapabilityTestDb({ userId: 'user-1' })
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

test('emailMessageList scopes the read to the signed-in owner', async () => {
	const context = await createContext()
	mocks.listOwnerEmailMessages.mockResolvedValue([])
	await emailMessageListCapability.handler(
		{ classification: 'quarantined', limit: 10 },
		context,
	)
	expect(mocks.listOwnerEmailMessages).toHaveBeenCalledWith(
		expect.objectContaining({
			ownerId: ownerIdFromStored('user-1'),
		}),
	)
})
