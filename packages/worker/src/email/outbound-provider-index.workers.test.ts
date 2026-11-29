import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { systemEmailOwnerId } from './email-owner.ts'
import {
	deleteOutboundProviderIndexByMessageId,
	getOutboundProviderIndexRow,
	loadOutboundProviderIndexHealthReport,
	upsertOutboundProviderIndexRow,
} from './outbound-provider-index.ts'
import { ensureEmailTestSchema } from './test-schema.ts'

import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
test('thin provider index persists after the USER graph is removed', async () => {
	await runEdge(ensureEmailTestSchema(env.APP_DB))
	const userId = `index-user-${crypto.randomUUID()}`
	const messageId = `index-message-${crypto.randomUUID()}`
	const providerMessageId = `index-provider-${crypto.randomUUID()}`
	const now = '2026-08-03T02:00:00.000Z'

	await runEdge(
		upsertOutboundProviderIndexRow({
			db: env.APP_DB,
			providerMessageId,
			userId: ownerIdFromStored(userId),
			messageId,
			inboxId: null,
			now,
		}),
	)
	expect(
		await runEdge(
			getOutboundProviderIndexRow({
				db: env.APP_DB,
				providerMessageId,
			}),
		),
	).toMatchObject({ userId, messageId, providerMessageId })
	expect(
		await runEdge(loadOutboundProviderIndexHealthReport({ db: env.APP_DB })),
	).toMatchObject({
		healthy: true,
		malformedCount: 0,
	})

	await runEdge(
		deleteOutboundProviderIndexByMessageId({
			db: env.APP_DB,
			messageId,
		}),
	)
	await expect(
		runEdge(getOutboundProviderIndexRow({ db: env.APP_DB, providerMessageId })),
	).resolves.toBeNull()
})

test('provider index rejects the dedicated system owner', async () => {
	await runEdge(ensureEmailTestSchema(env.APP_DB))
	await expect(
		runEdge(
			upsertOutboundProviderIndexRow({
				db: env.APP_DB,
				providerMessageId: `system-provider-${crypto.randomUUID()}`,
				userId: systemEmailOwnerId,
				messageId: `system-message-${crypto.randomUUID()}`,
				inboxId: null,
				now: new Date().toISOString(),
			}),
		),
	).rejects.toThrow(/CHECK constraint failed/)
})
