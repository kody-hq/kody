import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { findUserAccountByStableUserId } from '#worker/entitlements/service.ts'
import { ensureEmailTestSchema } from '#worker/email/test-schema.ts'
import { ensureEntitlementTestSchema } from '#worker/entitlements/test-schema.ts'
import { ensurePersonalOrg } from '#worker/orgs/provision.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

test('findUserAccountByStableUserId resolves accounts via indexed stable id and recovers from deletions', async () => {
	await runEdge(ensureEntitlementTestSchema(env.APP_DB))
	await runEdge(ensureEmailTestSchema(env.APP_DB))
	const email = `reverse-lookup-${crypto.randomUUID()}@example.com`
	const userId = testStableUserIdFromEmail(email)
	const username = `entitlement-service-${crypto.randomUUID().slice(0, 8)}`
	await seedAccount({
		db: env.APP_DB,
		email,
		username,
		plan: 'pro',
		stableUserId: userId,
	})
	await runEdge(
		ensurePersonalOrg(env.APP_DB, {
			stableUserId: userId,
			username,
			plan: 'pro',
		}),
	)

	expect(
		await runEdge(findUserAccountByStableUserId(env.APP_DB, userId)),
	).toEqual({
		email,
		plan: 'pro',
		emailVerified: true,
	})
	await env.APP_DB.prepare(
		`UPDATE orgs SET plan = 'enterprise-2099' WHERE id = ?`,
	)
		.bind(userId)
		.run()
	await env.APP_DB.prepare(
		`UPDATE users SET email_verified_at = NULL WHERE email = ?`,
	)
		.bind(email)
		.run()
	await expect(
		runEdge(findUserAccountByStableUserId(env.APP_DB, userId)),
	).rejects.toThrow('Stored plan is not a registered plan name.')
	await env.APP_DB.prepare(`DELETE FROM users WHERE email = ?`)
		.bind(email)
		.run()
	expect(
		await runEdge(findUserAccountByStableUserId(env.APP_DB, userId)),
	).toBeNull()
	expect(
		await runEdge(
			findUserAccountByStableUserId(env.APP_DB, `unknown-${userId}`),
		),
	).toBeNull()
	expect(
		await runEdge(findUserAccountByStableUserId(env.APP_DB, '  ')),
	).toBeNull()
})
