import type { DurableObjectOAuthClientProvider } from 'agents/mcp/do-oauth-client-provider'
import { z } from 'zod'
import { McpOAuthFailedError } from './oauth-issuer-endpoints.ts'

/** Public permission identifiers, never credentials or an arbitrary query string. */
export const mcpOAuthScopesSchema = z
	.array(
		z
			.string()
			.max(180)
			.regex(/^[A-Za-z0-9][A-Za-z0-9./:_-]*$/),
	)
	.min(1)
	.max(40)
	.refine(
		(values) =>
			new Set(values).size === values.length && values.join(' ').length <= 2000,
		'Use distinct OAuth scopes up to 2,000 characters in total.',
	)

export const mcpOAuthScopeLimitPrefix = 'mcp-oauth-scope-limit/'

export function mcpOAuthScopeLimitKey(serverId: string) {
	return mcpOAuthScopeLimitPrefix + serverId
}

type Storage = Pick<DurableObjectStorage, 'get'>

export async function readMcpOAuthScopeLimit(
	storage: Storage,
	serverId: string,
	provider?: object,
) {
	const found = provider && cached.get(provider)
	if (found?.id === serverId) return found.limit
	const value = await storage.get(mcpOAuthScopeLimitKey(serverId))
	const limit =
		value === undefined ? null : mcpOAuthScopesSchema.safeParse(value)
	if (limit && !limit.success)
		throw new McpOAuthFailedError(
			'The saved OAuth permission list is invalid. Remove this server and add it again.',
		)
	const scopes = limit?.data ?? null
	if (provider) cached.set(provider, { id: serverId, limit: scopes })
	return scopes
}

// The scope limit is immutable for a server's lifetime. A new provider
// reads it on first use, including after a restart or workspace transfer.
const cached = new WeakMap<
	object,
	{ id: string; limit: Array<string> | null }
>()

export async function providerScopeLimit(provider: {
	storage: Storage
	serverId: string
}) {
	return readMcpOAuthScopeLimit(provider.storage, provider.serverId, provider)
}

function reportedScopes(value: unknown, limit: ReadonlyArray<string>) {
	if (typeof value !== 'string' || !value || value.length > 2000) return null
	const names = value.split(' ')
	// Delimiters, case and the full identifier matter. A comma inside a scope
	// does not separate two OAuth scope tokens (RFC 6749 section 3.3).
	return names.every((name) => limit.includes(name))
		? [...new Set(names)]
		: null
}

/** Require a verifiable initial grant. A refresh may retain or narrow that grant. */
export function checkMcpOAuthGrant<T extends { scope?: string }>(input: {
	limit: ReadonlyArray<string>
	incoming: T
	existing: { scope?: string } | undefined
	newAuthorization: boolean
}): T {
	const maximum = input.newAuthorization
		? input.limit
		: reportedScopes(input.existing?.scope, input.limit)
	const reported =
		input.incoming.scope === undefined && !input.newAuthorization
			? maximum
			: maximum && reportedScopes(input.incoming.scope, maximum)
	if (!reported) {
		throw new McpOAuthFailedError(
			'The provider omitted the approved permissions or returned access beyond the requested scopes. Kody did not save the new token. Check access at the provider before reconnecting.',
		)
	}
	return { ...input.incoming, scope: reported.join(' ') }
}

export function requestedMcpOAuthScope(
	scopes: ReadonlyArray<string>,
	offered: string | null | undefined,
	priorScope?: string,
) {
	const names = offered?.split(' ')
	const prior = reportedScopes(priorScope, scopes)
	// The SDK can append offline_access automatically. Never send it
	// unless selected. Partial challenges must address a selected scope.
	const stepUp =
		prior &&
		names?.some((name) => scopes.includes(name)) &&
		names.every((name) => name === 'offline_access' || scopes.includes(name))
	if (
		!names ||
		!scopes.every(
			(scope) => names.includes(scope) || (stepUp && prior.includes(scope)),
		)
	) {
		throw new McpOAuthFailedError(
			'This server did not offer all the selected permissions. Check its OAuth scopes before reconnecting.',
		)
	}
	return scopes.join(' ')
}

/** The SDK resolves the same full scope list before registration and consent.
 * Limit just its client registration request. Leave MCP calls and token
 * exchanges, including renewals, untouched. */
export function withMcpOAuthRegistrationScopes(
	provider: DurableObjectOAuthClientProvider,
	base: typeof fetch,
): typeof fetch {
	return async (input, init) => {
		if (
			init?.method !== 'POST' ||
			typeof init.body !== 'string' ||
			!init.body.includes('"redirect_uris"')
		)
			return base(input, init)
		const limit = await providerScopeLimit(provider)
		if (!limit) return base(input, init)
		const discovery = await provider.discoveryState()
		const endpoint =
			discovery?.authorizationServerMetadata?.registration_endpoint ??
			(discovery?.authorizationServerUrl &&
				new URL('/register', discovery.authorizationServerUrl).href)
		const url = input instanceof Request ? input.url : String(input)
		if (!endpoint || new URL(endpoint).href !== url) return base(input, init)
		const body = JSON.parse(init.body) as Record<string, unknown>
		if (
			body.jsonrpc ||
			body.client_name !== provider.clientMetadata.client_name ||
			!Array.isArray(body.redirect_uris) ||
			body.redirect_uris.length !== 1 ||
			body.redirect_uris[0] !== provider.redirectUrl
		)
			return base(input, init)
		const scope = requestedMcpOAuthScope(
			limit,
			typeof body.scope === 'string' ? body.scope : undefined,
		)
		return base(input, { ...init, body: JSON.stringify({ ...body, scope }) })
	}
}

export function mcpOAuthScopeSummary(limit: Array<string>, tokens: unknown) {
	const scope =
		tokens && typeof tokens === 'object' && 'scope' in tokens
			? tokens.scope
			: null
	return { requested: limit, granted: reportedScopes(scope, limit) }
}
