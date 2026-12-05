import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { decryptMcpEventSubscriptionSigningSecrets } from '#worker/mcp/events/subscriptions-repo.ts'

/** Signing secrets for one stored subscription, read by id. */
export async function readMcpEventSigningSecrets(input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	userId: OwnerId
	id: string
	now: Date
}): Promise<Array<string>> {
	const row = await input.db
		.prepare(
			`SELECT secret_encrypted, previous_secret_encrypted, previous_secret_expires_at
			 FROM mcp_event_subscriptions
			 WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
		)
		.bind(input.userId, input.id)
		.first<{
			secret_encrypted: string
			previous_secret_encrypted: string | null
			previous_secret_expires_at: string | null
		}>()
	if (!row) throw new Error(`MCP event subscription ${input.id} not found.`)
	return await decryptMcpEventSubscriptionSigningSecrets({
		env: input.env,
		subscription: {
			id: input.id,
			userId: input.userId,
			encryptedSecrets: {
				current: row.secret_encrypted,
				previous: row.previous_secret_encrypted,
				previousExpiresAt: row.previous_secret_expires_at,
			},
		},
		now: input.now,
	})
}
