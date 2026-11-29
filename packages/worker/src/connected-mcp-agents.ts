import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	type ConnectedMcpAgent,
	labelInboundMcpClient,
	oauthGrantCreatedAtIso,
} from '#universal/connected-mcp-agents.ts'
import type { UserMeterEnv } from '#worker/entitlements/user-meter-client.ts'
import {
	forgetInboundMcpConnectionLastUsed,
	listInboundMcpConnectionLastUsed,
} from '#worker/inbound-mcp-connection-last-used.ts'
import {
	listUserOAuthGrants,
	listUserOAuthGrantsForClient,
	revokeOAuthGrant,
	type OAuthClientInfo,
	type OAuthGrantHelpers,
	type OAuthGrantListHelpers,
	type OAuthGrantListItem,
} from '#worker/oauth-grants.ts'
import { grantMatchesConsentOrg } from '#worker/orgs/oauth-grant.ts'

export type ConnectedMcpAgentListItem = ConnectedMcpAgent & {
	grantIds: Array<string>
}

export type InboundMcpConnectionState = {
	uniqueClientCount: number
	agents: Array<ConnectedMcpAgentListItem>
	listingFailed?: boolean
}

/**
 * Grants live under the person who approved them. Each one is bound to the org
 * chosen on the approval screen; grants from before org stamping belong to the
 * person's signup org.
 */
function grantsBoundToOrg(
	grants: Array<OAuthGrantListItem>,
	userId: OwnerId,
	orgId: OwnerId | undefined,
) {
	if (!orgId) return grants
	return grants.filter((grant) =>
		grantMatchesConsentOrg({ metadata: grant.metadata, userId, orgId }),
	)
}

export const loadInboundMcpConnectionState = Effect.fn(
	'connectedMcpAgents.loadInboundMcpConnectionState',
)(function* (
	helpers: OAuthGrantListHelpers | undefined,
	userId: OwnerId,
	options?: {
		env?: UserMeterEnv
		/** Only agents whose grants are bound to this org. */
		orgId?: OwnerId
	},
): Effect.fn.Return<InboundMcpConnectionState, unknown> {
	if (!helpers) {
		return { uniqueClientCount: 0, agents: [] }
	}
	return yield* Effect.gen(function* () {
		const [grants, lastUsedByClientId] = yield* Effect.all(
			[
				legacy('listUserOAuthGrants', () =>
					listUserOAuthGrants(helpers, userId),
				).pipe(
					Effect.map((all) => grantsBoundToOrg(all, userId, options?.orgId)),
				),
				options?.env
					? listInboundMcpConnectionLastUsed({ env: options.env, userId }).pipe(
							Effect.orElseSucceed(() => new Map<string, string>()),
						)
					: Effect.succeed(new Map<string, string>()),
			],
			{ concurrency: 'unbounded' },
		)
		return yield* labelInboundMcpGrants(helpers, grants, lastUsedByClientId)
	}).pipe(
		Effect.orElseSucceed(() => ({
			uniqueClientCount: 0,
			agents: [],
			listingFailed: true,
		})),
	)
})

/**
 * Kinds of the person's connected agents across all orgs, for counting
 * ecosystems. Pages grants keeping only each client's first redirect URI, so
 * a person with many grants never holds every grant (and its metadata) at
 * once. Throws when listing fails.
 */
export const loadInboundMcpAgentKinds = Effect.fn(
	'connectedMcpAgents.loadInboundMcpAgentKinds',
)(function* (
	helpers: OAuthGrantListHelpers,
	userId: OwnerId,
): Effect.fn.Return<Array<Pick<ConnectedMcpAgent, 'kind'>>, unknown> {
	const redirectUriByClient = new Map<string, string | undefined>()
	let cursor: string | undefined
	do {
		const page = yield* legacy('helpers.listUserGrants', () =>
			helpers.listUserGrants(userId, { cursor }),
		)
		for (const grant of page.items) {
			const clientId = grant.clientId?.trim() ?? ''
			if (!grant.id || !clientId) continue
			if (redirectUriByClient.get(clientId) !== undefined) continue
			redirectUriByClient.set(
				clientId,
				typeof grant.redirectUri === 'string' && grant.redirectUri
					? grant.redirectUri
					: undefined,
			)
		}
		cursor = page.cursor
	} while (cursor)
	const clientCache = new Map<string, OAuthClientInfo | null>()
	const kinds = new Array<Pick<ConnectedMcpAgent, 'kind'>>()
	for (const [clientId, grantRedirectUri] of redirectUriByClient) {
		const client = yield* lookupClientBestEffort(helpers, clientCache, clientId)
		const labeled = labelInboundMcpClient({
			clientId,
			clientName: client?.clientName,
			redirectUris: client?.redirectUris,
			clientUri: client?.clientUri,
			grantRedirectUri,
		})
		kinds.push({ kind: labeled.kind })
	}
	return kinds
})

/**
 * Revoke the person's grants for `clientId`. With `orgId`, only grants bound
 * to that org go; `clientRemains` reports grants the same client still holds
 * in other orgs, so per-client state is kept for them.
 */
export const revokeConnectedMcpAgent = Effect.fn(
	'connectedMcpAgents.revokeConnectedMcpAgent',
)(function* (input: {
	helpers: OAuthGrantHelpers
	userId: OwnerId
	clientId: string
	orgId?: OwnerId
	env?: UserMeterEnv
}): Effect.fn.Return<
	| { revoked: number; clientRemains: boolean }
	| { error: 'not_found'; clientRemains: boolean },
	unknown
> {
	const clientGrants = yield* legacy('listUserOAuthGrantsForClient', () =>
		listUserOAuthGrantsForClient(input.helpers, input.userId, input.clientId),
	)
	const grants = grantsBoundToOrg(clientGrants, input.userId, input.orgId)
	if (grants.length === 0) {
		return { error: 'not_found', clientRemains: clientGrants.length > 0 }
	}
	for (const grant of grants) {
		yield* legacy('revokeOAuthGrant', () =>
			revokeOAuthGrant(input.helpers, grant.id, input.userId),
		)
	}
	const clientRemains = clientGrants.length > grants.length
	if (clientRemains) return { revoked: grants.length, clientRemains }
	if (input.env) {
		yield* forgetInboundMcpConnectionLastUsed({
			env: input.env,
			userId: input.userId,
			clientId: input.clientId,
		}).pipe(Effect.ignore)
	}
	return { revoked: grants.length, clientRemains }
})

const labelInboundMcpGrants = Effect.fn(
	'connectedMcpAgents.labelInboundMcpGrants',
)(function* (
	helpers: OAuthGrantListHelpers,
	grants: Array<OAuthGrantListItem>,
	lastUsedByClientId: ReadonlyMap<string, string>,
): Effect.fn.Return<InboundMcpConnectionState, unknown> {
	const byClient = new Map<string, Array<OAuthGrantListItem>>()
	for (const grant of grants) {
		if (!grant.clientId) continue
		const existing = byClient.get(grant.clientId)
		if (existing) existing.push(grant)
		else byClient.set(grant.clientId, [grant])
	}

	const clientCache = new Map<string, OAuthClientInfo | null>()
	const agents = new Array<ConnectedMcpAgentListItem>()
	for (const [clientId, clientGrants] of byClient) {
		const client = yield* lookupClientBestEffort(helpers, clientCache, clientId)
		const labeled = labelInboundMcpClient({
			clientId,
			clientName: client?.clientName,
			redirectUris: client?.redirectUris,
			clientUri: client?.clientUri,
			grantRedirectUri: firstGrantRedirectUri(clientGrants),
		})
		agents.push({
			clientId,
			grantIds: clientGrants.map((grant) => grant.id),
			label: labeled.label,
			kind: labeled.kind,
			connectedAt: earliestGrantCreatedAt(clientGrants),
			lastUsedAt: lastUsedByClientId.get(clientId) ?? null,
		})
	}

	agents.sort(compareConnectedAgents)
	return {
		uniqueClientCount: byClient.size,
		agents,
	}
})

const lookupClientBestEffort = Effect.fn(
	'connectedMcpAgents.lookupClientBestEffort',
)(function* (
	helpers: OAuthGrantListHelpers,
	cache: Map<string, OAuthClientInfo | null>,
	clientId: string,
): Effect.fn.Return<OAuthClientInfo | null, unknown> {
	if (cache.has(clientId)) return cache.get(clientId) ?? null
	const lookupClient = helpers.lookupClient
	const client = lookupClient
		? yield* legacy('lookupClient', () =>
				lookupClient.call(helpers, clientId),
			).pipe(Effect.orElseSucceed(() => null))
		: null
	cache.set(clientId, client)
	return client
})

function firstGrantRedirectUri(grants: Array<OAuthGrantListItem>) {
	for (const grant of grants) {
		if (grant.redirectUri) return grant.redirectUri
	}
	return undefined
}

function earliestGrantCreatedAt(grants: Array<OAuthGrantListItem>) {
	let earliest: number | undefined
	for (const grant of grants) {
		if (typeof grant.createdAt !== 'number') continue
		if (earliest === undefined || grant.createdAt < earliest) {
			earliest = grant.createdAt
		}
	}
	return oauthGrantCreatedAtIso(earliest)
}

function compareConnectedAgents(
	left: ConnectedMcpAgentListItem,
	right: ConnectedMcpAgentListItem,
) {
	const leftUsed = left.lastUsedAt ?? ''
	const rightUsed = right.lastUsedAt ?? ''
	if (leftUsed !== rightUsed) return rightUsed.localeCompare(leftUsed)
	const leftAt = left.connectedAt ?? ''
	const rightAt = right.connectedAt ?? ''
	if (leftAt !== rightAt) return rightAt.localeCompare(leftAt)
	return left.label.localeCompare(right.label)
}
