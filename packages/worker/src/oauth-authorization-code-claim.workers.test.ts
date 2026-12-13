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

function grantKeyOf(code: string) {
	const [userId, grantId] = code.split(':')
	return `grant:${userId}:${grantId}`
}

async function tokenKeyOf(code: string, accessToken: string) {
	const [userId, grantId] = code.split(':')
	return `token:${userId}:${grantId}:${await sha256Hex(accessToken)}`
}

/** Commits like the provider: grant first, then the access token. */
function providerExchange(code: string, accessToken: string) {
	return async (exchangeEnv: Env) => {
		await exchangeEnv.OAUTH_KV.put(
			grantKeyOf(code),
			JSON.stringify({ redeemedBy: accessToken }),
		)
		await exchangeEnv.OAUTH_KV.put(await tokenKeyOf(code, accessToken), '{}')
		return Response.json({ access_token: accessToken })
	}
}

test('a holder whose lease expired before its grant write never commits', async () => {
	const { code } = await seedGrant()
	let clock = 0
	let takeover: Response | undefined

	const stale = await runSingleUseAuthorizationCodeExchange({
		env,
		code,
		now: () => clock,
		exchange: async (exchangeEnv) => {
			clock = 61_000
			takeover = await runSingleUseAuthorizationCodeExchange({
				env,
				code,
				now: () => clock,
				exchange: providerExchange(code, 'replacement'),
			})
			return providerExchange(code, 'stale')(exchangeEnv)
		},
	})

	expect(takeover?.status).toBe(200)
	expect(stale.status).toBe(400)
	expect(await stale.json()).toMatchObject({ error: 'invalid_grant' })
	expect(await env.OAUTH_KV.get(grantKeyOf(code), 'json')).toEqual({
		redeemedBy: 'replacement',
	})
	expect(await env.OAUTH_KV.get(await tokenKeyOf(code, 'stale'))).toBeNull()
	expect(
		await env.OAUTH_KV.get(await tokenKeyOf(code, 'replacement')),
	).not.toBeNull()
})

test('the grant write renews the lease, so no request takes over mid-commit', async () => {
	const { code, codeHash } = await seedGrant()
	let clock = 0
	let retry: Response | undefined

	const first = await runSingleUseAuthorizationCodeExchange({
		env,
		code,
		now: () => clock,
		exchange: async (exchangeEnv) => {
			clock = 59_000
			const response = await providerExchange(code, 'first')(exchangeEnv)
			clock = 61_000
			retry = await runSingleUseAuthorizationCodeExchange({
				env,
				code,
				now: () => clock,
				exchange: providerExchange(code, 'retry'),
			})
			return response
		},
	})

	expect(first.status).toBe(200)
	expect(retry?.status).toBe(400)
	expect(await claimRow(codeHash)).toMatchObject({ state: 'consumed' })
})

test('a holder that loses its lease after committing keeps the replacement tokens', async () => {
	const { code, codeHash } = await seedGrant()
	let clock = 0
	let takeover: Response | undefined

	const slow = await runSingleUseAuthorizationCodeExchange({
		env,
		code,
		now: () => clock,
		exchange: async (exchangeEnv) => {
			const response = await providerExchange(code, 'slow')(exchangeEnv)
			// Another colo still reads the grant as it was before the commit.
			await env.OAUTH_KV.put(
				grantKeyOf(code),
				JSON.stringify({ authCodeId: codeHash }),
			)
			clock = 121_000
			takeover = await runSingleUseAuthorizationCodeExchange({
				env,
				code,
				now: () => clock,
				exchange: providerExchange(code, 'replacement'),
			})
			return response
		},
	})

	expect(takeover?.status).toBe(200)
	expect(slow.status).toBe(400)
	expect(await slow.json()).toMatchObject({ error: 'invalid_grant' })
	expect(await env.OAUTH_KV.get(await tokenKeyOf(code, 'slow'))).toBeNull()
	expect(
		await env.OAUTH_KV.get(await tokenKeyOf(code, 'replacement')),
	).not.toBeNull()
	expect(await env.OAUTH_KV.get(grantKeyOf(code))).not.toBeNull()
})
