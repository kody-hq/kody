import { expect, test, vi } from 'vitest'
import { createMcpClientOAuthProvider } from './client-id-metadata.ts'
import { McpOAuthFailedError } from './oauth-issuer-endpoints.ts'
import {
	mcpOAuthScopeLimitKey,
	mcpOAuthScopesSchema,
	mcpOAuthScopeSummary,
	providerScopeLimit,
	requestedMcpOAuthScope,
	withMcpOAuthRegistrationScopes,
} from './oauth-scopes.ts'

test('permission names are explicit, distinct, bounded and case sensitive', () => {
	const scopes = [
		'items.read',
		'drafts:write',
		'User.Read',
		'https://api.example/scope',
	]
	expect(mcpOAuthScopesSchema.parse(scopes)).toEqual(scopes)
	for (const input of [
		[],
		[''],
		['a b'],
		[' a'],
		['a '],
		['a,b'],
		['a\tb'],
		['a\nb'],
		['a\n'],
		['*'],
		['a', 'a'],
		['a&state=1'],
		['a'.repeat(181)],
		Array.from({ length: 41 }, (_, i) => String(i)),
		Array.from({ length: 13 }, (_, i) => String(i) + 'a'.repeat(160)),
	]) {
		expect(mcpOAuthScopesSchema.safeParse(input).success).toBe(false)
	}
	expect(requestedMcpOAuthScope(scopes, 'extra ' + scopes.join(' '))).toBe(
		scopes.join(' '),
	)
	for (const offered of [
		null,
		undefined,
		'',
		'Items.read',
		'items.readx',
		'user.read',
		'items.read,drafts:write',
	]) {
		expect(() => requestedMcpOAuthScope(['items.read'], offered)).toThrow(
			McpOAuthFailedError,
		)
	}
})

test('a partial offer only completes a matching, previously approved selection', () => {
	const limit = ['read', 'edit', 'create']
	expect(
		requestedMcpOAuthScope(limit, 'create offline_access', 'read edit'),
	).toBe('read edit create')
	for (const [offer, prior] of [
		['edit create', undefined],
		['edit', 'read'],
		['edit publish', 'read create'],
		['edit', 'read create publish'],
		['', 'read edit create'],
		['publish', 'read edit create'],
	] as const)
		expect(() => requestedMcpOAuthScope(limit, offer, prior)).toThrow(
			McpOAuthFailedError,
		)
})

test('summary contains only approved identifiers and never token fields or untrusted scope text', () => {
	const requested = ['docs.read', 'docs.edit']
	expect(
		mcpOAuthScopeSummary(requested, {
			scope: 'docs.read docs.read',
			access_token: 'test',
		}),
	).toEqual({ requested, granted: ['docs.read'] })
	for (const scope of [
		null,
		undefined,
		{},
		['docs.edit'],
		'read',
		'docs.edit ',
		'docs.read other',
		'docs.read\tdocs.edit',
	]) {
		expect(mcpOAuthScopeSummary(requested, { scope })).toEqual({
			requested,
			granted: null,
		})
	}
})

test('a provider caches only its current server and never treats an invalid list as unrestricted', async () => {
	const get = vi.fn(async (key: string) =>
		key === mcpOAuthScopeLimitKey('none')
			? undefined
			: key === mcpOAuthScopeLimitKey('limited')
				? ['read']
				: [],
	)
	const provider = {
		storage: { get } as unknown as DurableObjectStorage,
		serverId: 'none',
	}
	expect(await providerScopeLimit(provider)).toBeNull()
	expect(await providerScopeLimit(provider)).toBeNull()
	provider.serverId = 'limited'
	expect(await providerScopeLimit(provider)).toEqual(['read'])
	expect(await providerScopeLimit(provider)).toEqual(['read'])
	expect(get).toHaveBeenCalledTimes(2)
	provider.serverId = 'damaged'
	await expect(providerScopeLimit(provider)).rejects.toThrow(
		McpOAuthFailedError,
	)
})

test('the DCR wrapper leaves MCP messages and unrelated requests alone', async () => {
	const registration = 'https://auth.example/register'
	const endpoint = 'https://lists.example/mcp'
	const storage = {
		get: async (key: string) =>
			key === mcpOAuthScopeLimitKey('test')
				? ['read']
				: { authorizationServerUrl: 'https://auth.example' },
	} as unknown as DurableObjectStorage
	const provider = createMcpClientOAuthProvider(
		storage,
		'https://kody.codes/account/mcp-servers/oauth/callback',
	)
	provider.serverId = 'test'
	const base = vi.fn<typeof fetch>(async () => new Response())
	const send = withMcpOAuthRegistrationScopes(provider, base)
	const message = { ...provider.clientMetadata, scope: 'read publish' }
	for (const [url, body] of [
		[endpoint, message],
		[registration, { ...message, jsonrpc: '2.0', method: 'tools/call' }],
		[registration, { ...message, client_name: 'Other' }],
		[registration, { ...message, redirect_uris: [endpoint] }],
	] as const) {
		const init = { method: 'POST', body: JSON.stringify(body) }
		await send(url, init)
		expect(base).toHaveBeenLastCalledWith(url, init)
	}
	base.mockClear()
	await expect(
		send(registration, {
			method: 'POST',
			body: JSON.stringify({ ...message, scope: 'publish' }),
		}),
	).rejects.toThrow(McpOAuthFailedError)
	expect(base).not.toHaveBeenCalled()
})
