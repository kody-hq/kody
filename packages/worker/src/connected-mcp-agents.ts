import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	type ConnectedMcpAgent,
	type ConnectedMcpAgentGrantScope,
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
import {
	grantMatchesConsentOrg,
	orgAccessIncludes,
	readGrantProfileId,
	readOrgAccessClaim,
	readOrgIdFromGrantMetadata,
} from '#worker/orgs/oauth-grant.ts'
import { readEffectiveOrgAccess } from '#worker/orgs/oauth-org-access-lifecycle.ts'
import { loadOrgBindingsForSlugs } from '#worker/orgs/repo.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import { loadOAuthProfile } from '#worker/profiles/oauth-binding.ts'

type ConnectedMcpAgentListItem = ConnectedMcpAgent & {
	grantIds: Array<string>
}

async function grantsVisibleToOrg(
	grants: Array<OAuthGrantListItem>,
	userId: OwnerId,
	options?: {
		orgId?: OwnerId
		orgSlug?: string | null
		env?: UserMeterEnv & { APP_DB?: D1Database }
	},
) {
	const orgId = options?.orgId
	if (!orgId) return grants
	const db = options?.env?.APP_DB
	const slug = options?.orgSlug
	let eligible: Promise<boolean> | undefined
	return (
		await mapWithConcurrency(grants, 6, async (grant) => {
			const claim = readOrgAccessClaim(grant.metadata)
			if (!claim) return null
			if (claim.mode === 'single') {
				if (claim.orgId !== orgId) return null
				return grant
			}
			if (!db || !slug) return null
			const effective = await readEffectiveOrgAccess(db, userId, grant.metadata)
			if (!effective || !orgAccessIncludes(effective, orgId)) return null
			eligible ??= loadOrgBindingsForSlugs(db, userId, [slug], {
				excluded: new Set(),
			}).then((bindings) => bindings.get(slug)?.org.id === orgId)
			return (await eligible)
				? { ...grant, metadata: { orgAccess: effective } }
				: null
		})
	).filter((grant): grant is OAuthGrantListItem => grant !== null)
}

export type InboundMcpConnectionState = {
	uniqueClientCount: number
	agents: Array<ConnectedMcpAgentListItem>
	listingFailed?: boolean
}

/** Check for a grant with a client ID across orgs, without classifying it. */
export async function hasInboundMcpConnection(
	helpers: OAuthGrantListHelpers | undefined,
	userId: OwnerId,
): Promise<boolean> {
	if (!helpers) return false
	let cursor: string | undefined
	do {
		const page = await helpers.listUserGrants(userId, { cursor })
		if (page.items.some((grant) => grant.id && grant.clientId?.trim())) {
			return true
		}
		cursor = page.cursor
	} while (cursor)
	return false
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

export async function loadInboundMcpConnectionState(
	helpers: OAuthGrantListHelpers | undefined,
	userId: OwnerId,
	options?: {
		env?: UserMeterEnv & { APP_DB?: D1Database }
		/** Only agents whose grants are bound to this org. */
		orgId?: OwnerId
		orgSlug?: string | null
		profileDb?: D1Database
	},
): Promise<InboundMcpConnectionState> {
	if (!helpers) {
		return { uniqueClientCount: 0, agents: [] }
	}
	try {
		const [grants, lastUsedByClientId] = await Promise.all([
			listUserOAuthGrants(helpers, userId).then((all) =>
				runOnD1Primary(() => grantsVisibleToOrg(all, userId, options)),
			),
			options?.env
				? listInboundMcpConnectionLastUsed({
						env: options.env,
						userId,
					}).catch((error: unknown) => {
						reportHandledError('load-inbound-mcp-connection-last-used', error)
						return new Map<string, string>()
					})
				: Promise.resolve(new Map<string, string>()),
		])
		return await labelInboundMcpGrants(
			helpers,
			grants,
			lastUsedByClientId,
			userId,
			options?.profileDb,
		)
	} catch (error) {
		reportHandledError('load-inbound-mcp-connection-state', error)
		return { uniqueClientCount: 0, agents: [], listingFailed: true }
	}
}

/**
 * Kinds of the person's connected agents across all orgs, for counting
 * ecosystems. Keeps the first nonempty grant redirect URI for each client,
 * then classifies it with best-effort client metadata. Throws when listing
 * grants fails.
 */
export async function loadInboundMcpAgentKinds(
	helpers: OAuthGrantListHelpers,
	userId: OwnerId,
): Promise<Array<Pick<ConnectedMcpAgent, 'kind'>>> {
	const redirectUriByClient = new Map<string, string | undefined>()
	let cursor: string | undefined
	do {
		const page = await helpers.listUserGrants(userId, { cursor })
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
	const kinds = new Array<Pick<ConnectedMcpAgent, 'kind'>>()
	for (const [clientId, grantRedirectUri] of redirectUriByClient) {
		const client = await lookupClientBestEffort(helpers, clientId)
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
}

/**
 * Revoke the person's grants for `clientId`. With `orgId`, only grants bound
 * to that org go; `clientRemains` reports grants the same client still holds
 * in other orgs, so per-client state is kept for them.
 */
export async function revokeConnectedMcpAgent(input: {
	helpers: OAuthGrantHelpers
	userId: OwnerId
	clientId: string
	orgId?: OwnerId
	env?: UserMeterEnv & { APP_DB?: D1Database }
}): Promise<
	| { revoked: number; clientRemains: boolean }
	| { error: 'not_found'; clientRemains: boolean }
> {
	const clientGrants = await listUserOAuthGrantsForClient(
		input.helpers,
		input.userId,
		input.clientId,
	)
	const grants = grantsBoundToOrg(clientGrants, input.userId, input.orgId)
	if (grants.length === 0) {
		return { error: 'not_found', clientRemains: clientGrants.length > 0 }
	}
	for (const grant of grants) {
		await revokeOAuthGrant(
			input.helpers,
			grant.id,
			input.userId,
			input.env?.APP_DB,
		)
	}
	const clientRemains = clientGrants.length > grants.length
	if (clientRemains) return { revoked: grants.length, clientRemains }
	if (input.env) {
		await forgetInboundMcpConnectionLastUsed({
			env: input.env,
			userId: input.userId,
			clientId: input.clientId,
		}).catch((error: unknown) =>
			reportHandledError('revoke-connected-mcp-agent-forget-last-used', error),
		)
	}
	return { revoked: grants.length, clientRemains }
}

async function labelInboundMcpGrants(
	helpers: OAuthGrantListHelpers,
	grants: Array<OAuthGrantListItem>,
	lastUsedByClientId: ReadonlyMap<string, string>,
	personId: string,
	profileDb?: D1Database,
): Promise<InboundMcpConnectionState> {
	const byClient = new Map<string, Array<OAuthGrantListItem>>()
	for (const grant of grants) {
		if (!grant.clientId) continue
		const existing = byClient.get(grant.clientId)
		if (existing) existing.push(grant)
		else byClient.set(grant.clientId, [grant])
	}

	const agents = await mapWithConcurrency(
		[...byClient],
		6,
		async ([clientId, clientGrants]) => {
			const [client, profileBindings] = await Promise.all([
				lookupClientBestEffort(helpers, clientId),
				profileDb
					? loadConnectionProfileBindings(profileDb, personId, clientGrants)
					: [],
			])
			const labeled = labelInboundMcpClient({
				clientId,
				clientName: client?.clientName,
				redirectUris: client?.redirectUris,
				clientUri: client?.clientUri,
				grantRedirectUri: firstGrantRedirectUri(clientGrants),
			})
			const grantScopes = clientGrants.flatMap(
				(grant): Array<ConnectedMcpAgentGrantScope> => {
					const claim = readOrgAccessClaim(grant.metadata)
					if (!claim) return []
					switch (claim.mode) {
						case 'all':
							return [{ mode: 'all' }]
						case 'selected':
							return [{ mode: 'selected', count: claim.orgIds.length }]
						case 'single':
							return [
								{
									mode: 'single',
									orgId: claim.orgId,
									profileId: readGrantProfileId(grant.metadata),
								},
							]
					}
				},
			)
			return {
				clientId,
				grantIds: clientGrants.map((grant) => grant.id),
				label: labeled.label,
				kind: labeled.kind,
				connectedAt: earliestGrantCreatedAt(clientGrants),
				lastUsedAt: lastUsedByClientId.get(clientId) ?? null,
				...(grantScopes.length ? { grantScopes } : {}),
				...(profileBindings.length ? { profileBindings } : {}),
			}
		},
	)

	agents.sort(compareConnectedAgents)
	return {
		uniqueClientCount: byClient.size,
		agents,
	}
}

async function loadConnectionProfileBindings(
	db: D1Database,
	personId: string,
	grants: ReadonlyArray<OAuthGrantListItem>,
): Promise<NonNullable<ConnectedMcpAgent['profileBindings']>> {
	const profiles = new Map<string, string | null>()
	for (const grant of grants) {
		const profileId = readGrantProfileId(grant.metadata)
		if (profileId !== null)
			profiles.set(profileId, readOrgIdFromGrantMetadata(grant.metadata))
	}
	return mapWithConcurrency([...profiles], 4, async ([profileId, orgId]) => {
		const profile =
			orgId && profileId
				? await loadOAuthProfile(db, { orgId, personId, profileId })
				: null
		return {
			name: profile?.name ?? (profileId || 'Unknown'),
			status: profile?.status ?? 'unavailable',
		}
	})
}

async function lookupClientBestEffort(
	helpers: OAuthGrantListHelpers,
	clientId: string,
): Promise<OAuthClientInfo | null> {
	if (!helpers.lookupClient) return null
	try {
		return await helpers.lookupClient(clientId)
	} catch (error) {
		reportHandledError('lookup-client-best-effort', error)
		return null
	}
}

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
