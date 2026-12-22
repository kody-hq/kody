import { expect, test, vi } from 'vitest'
import { mcpClientCliSupport } from '#universal/prefer-local-cli-execute.ts'
import { resolveMcpOAuthClientKind } from './oauth-client-kind.ts'

test.each([
	['Claude Code', 'claude-code', 'coding'],
	['Grok Bot', 'grok-bot', 'coding'],
	['ChatGPT', 'chatgpt', 'web-only'],
	['Unrecognized', null, 'unknown'],
] as const)(
	'classifies and caches the OAuth registration for %s',
	async (clientName, kind, support) => {
		const lookupClient = vi.fn(async () => ({ clientName }))
		const env = { OAUTH_PROVIDER: { lookupClient } } as unknown as Env
		const clientId = `dynamic-${clientName}`
		const results = await Promise.all([
			resolveMcpOAuthClientKind(env, clientId),
			resolveMcpOAuthClientKind(env, clientId),
		])
		expect(results).toEqual([kind, kind])
		expect(mcpClientCliSupport(results[0])).toBe(support)
		expect(await resolveMcpOAuthClientKind(env, clientId)).toBe(kind)
		expect(lookupClient).toHaveBeenCalledExactlyOnceWith(clientId)
	},
)

test('falls back to the registered ID on lookup failure and skips missing IDs', async () => {
	const lookupClient = vi.fn(async () => {
		throw new Error('lookup failed')
	})
	const env = { OAUTH_PROVIDER: { lookupClient } } as unknown as Env
	expect(await resolveMcpOAuthClientKind(env, ' ')).toBeNull()
	expect(lookupClient).not.toHaveBeenCalled()
	expect(
		await resolveMcpOAuthClientKind(env, 'https://chatgpt.com/connector.json'),
	).toBe('chatgpt')
	expect(lookupClient).toHaveBeenCalledTimes(1)
})
