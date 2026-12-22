import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { labelInboundMcpClient } from '#universal/connected-mcp-agents.ts'
import type { McpClientKind } from '#universal/onboarding-mcp-clients.ts'
import { lookupClientBestEffort } from '#worker/connected-mcp-agents.ts'
import type { OAuthGrantListHelpers } from '#worker/oauth-grants.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'

type ClientLookup = Pick<OAuthGrantListHelpers, 'lookupClient'>
type ClientKindEnv = Env & { OAUTH_PROVIDER?: ClientLookup }

const clientKinds = isolateCollection(
	new PromiseLruCache<McpClientKind | null>({ ttlMs: 60_000, limit: 512 }),
)

export async function resolveMcpOAuthClientKind(
	env: ClientKindEnv,
	oauthClientId: string | null | undefined,
): Promise<McpClientKind | null> {
	const clientId = oauthClientId?.trim()
	if (!clientId) return null
	try {
		return await clientKinds.getOrCreate({
			cacheKey: clientId,
			create: async () => {
				const helpers = await resolveOAuthHelpers<ClientLookup>(env)
				const client =
					helpers && (await lookupClientBestEffort(helpers, clientId))
				return labelInboundMcpClient({
					clientId,
					clientName: client?.clientName,
					redirectUris: client?.redirectUris,
					clientUri: client?.clientUri,
				}).kind
			},
		})
	} catch (error) {
		reportHandledError('resolve-mcp-oauth-client-kind', error)
		return labelInboundMcpClient({ clientId }).kind
	}
}
