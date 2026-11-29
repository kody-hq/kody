import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { env } from 'cloudflare:workers'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { expect, test } from 'vitest'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { sendOutboundEmail } from './outbound.ts'
import { ensureEmailTestSchema } from './test-schema.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
const platformBaseUrl = 'https://kody.example.com'
const platformDomain = 'inbox.kody.example.com'

function createBindingSendEnv() {
	return {
		...env,
		APP_BASE_URL: platformBaseUrl,
		EMAIL: {
			async send() {
				return { messageId: 'provider-storage-meter' }
			},
		},
	}
}

async function seedVerifiedAccount(email: string) {
	const username = `meter-${crypto.randomUUID().slice(0, 8)}`
	const stableUserId = testStableUserIdFromEmail(email)
	await env.APP_DB.prepare(
		`INSERT INTO users (username, email, password_hash, email_verified_at, stable_user_id)
			VALUES (?, ?, ?, ?, ?)`,
	)
		.bind(
			username,
			email,
			'test-password-hash',
			new Date().toISOString(),
			stableUserId,
		)
		.run()
	await Effect.runPromise(
		provisionPersonalOrg(env.APP_DB, {
			stableUserId,
			username,
			plan: 'max',
		}),
	)
	return {
		username,
		from: `${username}@${platformDomain}`,
		userId: stableUserId,
	}
}

test('sendOutboundEmail reserves storage bytes in UserMeter', async () => {
	silenceIncidentalRuntimeWarnings()
	await runEdge(ensureEmailTestSchema(env.APP_DB))

	const accountEmail = `storage-meter-${crypto.randomUUID()}@example.com`
	const { userId } = await seedVerifiedAccount(accountEmail)
	const initialMeterBytes = 42
	await userMeterRpc({
		env,
		userId: ownerIdFromStored(userId),
	}).setStorageBytes({
		bytes: initialMeterBytes,
		updatedAt: '2026-07-31T11:00:00.000Z',
	})

	const result = await runEdge(
		sendOutboundEmail({
			env: createBindingSendEnv(),
			userId: ownerIdFromStored(userId),
			accountEmail,
			recipientPolicy: 'self',
			subject: 'Storage meter reserve',
			text: 'Outbound body for storage reservation.',
		}),
	)

	expect(result.status).toBe('sent')
	expect(result.providerMessageId).toBe('provider-storage-meter')

	const meterAfter = await userMeterRpc({
		env,
		userId: ownerIdFromStored(userId),
	}).readStorageBytes()
	if (meterAfter.outcome !== 'ready') {
		throw new Error('Expected a ready UserMeter storage read after reserve.')
	}
	expect(meterAfter.bytes).toBeGreaterThan(initialMeterBytes)
}, 30_000)
