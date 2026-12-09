import { expect, test, vi } from 'vitest'
import { env } from 'cloudflare:workers'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { runSingleUseAuthorizationCodeExchange } from './oauth-authorization-code-claim.ts'
import { ensureOAuthAuthorizationCodeClaimsTestSchema } from '#worker/test-support/oauth-authorization-code-claims-test-schema.ts'

const tokens = async () => Response.json({ access_token: 'minted' })

async function seedGrant() {
	await ensureOAuthAuthorizationCodeClaimsTestSchema(env.APP_DB)
	const grantId = crypto.randomUUID()
	const code = `claim-user:${grantId}:secret-${crypto.randomUUID()}`
	await env.OAUTH_KV.put(
		`grant:claim-user:${grantId}`,
		JSON.stringify({ authCodeId: await sha256Hex(code) }),
	)
	return { code, codeHash: await sha256Hex(code) }
}

async function claimRow(codeHash: string) {
	return env.APP_DB.prepare(
		`SELECT state FROM oauth_authorization_code_claims WHERE code_hash = ?`,
	)
		.bind(codeHash)
		.first<{ state: string }>()
}

test('a code that matches no stored grant never writes a claim', async () => {
	await ensureOAuthAuthorizationCodeClaimsTestSchema(env.APP_DB)
	const code = `claim-user:${crypto.randomUUID()}:guess`
	const exchange = vi.fn(tokens)

	const response = await runSingleUseAuthorizationCodeExchange({
		env,
		code,
		exchange,
	})

	expect(response.status).toBe(400)
	expect(await response.json()).toMatchObject({ error: 'invalid_grant' })
	expect(exchange).not.toHaveBeenCalled()
	expect(await claimRow(await sha256Hex(code))).toBeNull()
})

test('a provider server error burns the code instead of releasing it', async () => {
	const { code, codeHash } = await seedGrant()

	const failed = await runSingleUseAuthorizationCodeExchange({
		env,
		code,
		exchange: async () => new Response('boom', { status: 500 }),
	})
	expect(failed.status).toBe(500)
	expect(await claimRow(codeHash)).toMatchObject({ state: 'consumed' })

	// Stale KV could let the provider mint again; the guard still refuses.
	const retry = await runSingleUseAuthorizationCodeExchange({
		env,
		code,
		exchange: tokens,
	})
	expect(retry.status).toBe(400)
	expect(await retry.json()).toMatchObject({ error: 'invalid_grant' })
})

test('an exchange that outlives its lease does not return its tokens', async () => {
	const { code } = await seedGrant()
	let takeover: Response | undefined

	const slow = await runSingleUseAuthorizationCodeExchange({
		env,
		code,
		now: () => 0,
		exchange: async () => {
			takeover = await runSingleUseAuthorizationCodeExchange({
				env,
				code,
				now: () => 61_000,
				exchange: tokens,
			})
			return tokens()
		},
	})

	expect(takeover?.status).toBe(200)
	expect(slow.status).toBe(400)
	expect(await slow.json()).toMatchObject({ error: 'invalid_grant' })
})
