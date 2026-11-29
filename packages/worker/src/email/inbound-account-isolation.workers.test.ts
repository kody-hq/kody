import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { env } from 'cloudflare:workers'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { ensureUsageRollupsTestSchema } from '#worker/usage/test-schema.ts'
import { handleInboundEmail } from './inbound.ts'
import { mailboxRpc } from './mailbox-client.ts'
import { createForwardableEmailMessage } from './test-fixtures.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { ensureEmailTestSchema } from './test-schema.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

const platformBaseUrl = 'https://kody.example.com'
const platformDomain = 'inbox.kody.example.com'

function createInboundEnv() {
	return { ...env, APP_BASE_URL: platformBaseUrl }
}

async function seedAccount(input: {
	username: string
	email: string
	plan: 'free' | 'max'
	emailVerifiedAt: string | null
	stableUserId: string
}) {
	await env.APP_DB.prepare(
		`INSERT INTO users (username, email, password_hash, email_verified_at, stable_user_id)
			VALUES (?, ?, ?, ?, ?)`,
	)
		.bind(
			input.username,
			input.email,
			'test-password-hash',
			input.emailVerifiedAt,
			input.stableUserId,
		)
		.run()
	await Effect.runPromise(
		provisionPersonalOrg(env.APP_DB, {
			stableUserId: input.stableUserId,
			username: input.username,
			plan: input.plan,
		}),
	)
}

// Boots the full inbound pipeline plus mailbox DOs; needs headroom beyond the
// 5s local default when the whole suite runs in parallel.
test(
	'inbound verification is the resolved org person, not another account',
	{ timeout: 30_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		await Effect.runPromise(ensureEmailTestSchema(env.APP_DB))
		await Effect.runPromise(ensureUsageRollupsTestSchema(env.APP_DB))

		const otherEmail = `other-plan-${crypto.randomUUID()}@example.com`
		const otherUserId = testStableUserIdFromEmail(otherEmail)
		const otherUsername = `other-${crypto.randomUUID().slice(0, 8)}`
		await seedAccount({
			username: otherUsername,
			email: otherEmail,
			plan: 'max',
			emailVerifiedAt: new Date().toISOString(),
			stableUserId: otherUserId,
		})

		const recipientEmail = `recipient-${crypto.randomUUID()}@example.com`
		const recipientUserId = testStableUserIdFromEmail(recipientEmail)
		const recipientUsername = `recv-${crypto.randomUUID().slice(0, 8)}`
		await seedAccount({
			username: recipientUsername,
			email: recipientEmail,
			plan: 'free',
			emailVerifiedAt: null,
			stableUserId: recipientUserId,
		})

		// The handle resolves to the recipient's org. Verification is that
		// person's row, so the other account's verified max plan cannot apply.
		const address = `${recipientUsername}@${platformDomain}`
		const message = createForwardableEmailMessage({
			from: 'stranger@example.net',
			to: address,
			raw: [
				'From: Stranger <stranger@example.net>',
				`To: ${address}`,
				'Subject: Cross-account plan probe',
				`Message-ID: <isolation-${crypto.randomUUID()}@example.net>`,
				'',
				'Must not inherit another account verification or plan.',
			].join('\r\n'),
		})
		await runEdge(handleInboundEmail(message, createInboundEnv()))

		// Dual-scoped miss → unverified gate (not the other account's verified/max).
		expect(message.rejectedReason).toBe('Account email is not verified.')

		const recipientMailbox = mailboxRpc({
			env,
			userId: ownerIdFromStored(recipientUserId),
		})
		const otherMailbox = mailboxRpc({
			env,
			userId: ownerIdFromStored(otherUserId),
		})
		expect(await recipientMailbox.listMessages({ limit: 10 })).toMatchObject({
			messages: [],
		})
		expect(await otherMailbox.listMessages({ limit: 10 })).toMatchObject({
			messages: [],
		})

		const recipientEvents = await recipientMailbox.listDeliveryEvents({
			limit: 10,
		})
		expect(
			recipientEvents.map((event) => JSON.parse(event.detailJson)),
		).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					reason: 'Account email is not verified.',
					phase: 'account-verification',
				}),
			]),
		)

		expect(await otherMailbox.listDeliveryEvents({ limit: 10 })).toEqual([])
	},
)
