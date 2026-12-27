import type { AccountMcpServersLoaderData } from '#universal/loader-data.ts'
import {
	listScopeIncludes,
	loadResourceListScope,
} from '#worker/authorization/authorize.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	buildMcpServerStatusView,
	loadMcpClientHubReadSnapshotOrNull,
} from '#mcp/capabilities/mcp-servers/shared.ts'
import {
	attachCatalogLogoPath,
	listPlatformProviderMarks,
} from '#worker/integrations/provider-marks.ts'
import { buildMcpServerAutoLogoPath } from '#worker/mcp-client/mcp-server-logo.ts'
import {
	listMcpServerSettings,
	resolveMcpServerOAuthClientUrls,
} from '#worker/mcp-client/settings-service.ts'
import {
	getSavedPackageById,
	listSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

export async function loadAccountMcpServersData(input: {
	env: Env
	user: AuthenticatedUser
	requestUrl?: string | URL | null
	includeStatus?: boolean
	/** Only approval links need a package label in the initial response. */
	packageOptions?: { approvalPackageId?: string }
	waitUntil?: (promise: Promise<unknown>) => void
}): Promise<AccountMcpServersLoaderData> {
	const userId = input.user.request.org.id
	const oauth = resolveMcpServerOAuthClientUrls({
		env: input.env,
		requestUrl: input.requestUrl,
	})
	const approvalPackageId = input.packageOptions?.approvalPackageId?.trim()
	const scopeContext = { env: input.env, request: input.user.request }
	const [allSettings, allSavedPackages, serverScope, packageScope] =
		await Promise.all([
			listMcpServerSettings({ env: input.env, userId }),
			input.packageOptions
				? approvalPackageId
					? getSavedPackageById(input.env.APP_DB, {
							userId,
							packageId: approvalPackageId,
						}).then((entry) => (entry ? [entry] : []))
					: []
				: listSavedPackagesByUserId(input.env.APP_DB, { userId }),
			// The same scopes `mcpServerList` and package reads enforce.
			loadResourceListScope(scopeContext, 'integration:read', 'credential'),
			loadResourceListScope(scopeContext, 'package:read', 'package'),
		])
	const settings = allSettings.filter((setting) =>
		listScopeIncludes(serverScope, setting.id),
	)
	const savedPackages = allSavedPackages.filter((entry) =>
		listScopeIncludes(packageScope, entry.id),
	)
	const [marks, snapshot] =
		settings.length > 0 && input.includeStatus !== false
			? await Promise.all([
					listPlatformProviderMarks({ db: input.env.APP_DB }),
					loadMcpClientHubReadSnapshotOrNull({ env: input.env, userId }),
				])
			: [[], null]
	// Only the separate status query requires a snapshot. Reject that refresh
	// so the query retains matching details and setup can exclude stale data.
	if (
		input.includeStatus === true &&
		settings.length > 0 &&
		snapshot === null
	) {
		throw new Error('Could not load MCP server status.')
	}
	const snapshotsByServer = new Map(
		snapshot?.servers.map((server) => [server.serverId, server]),
	)
	return {
		ok: true,
		email: input.user.email,
		username: input.user.username,
		oauthClientOrigin: oauth.clientOrigin,
		oauthCallbackUrl: oauth.callbackUrl,
		oauthClientMetadataUrl: oauth.clientMetadataUrl,
		servers: settings.map((setting) => {
			const server = snapshotsByServer.get(setting.id) ?? null
			return attachCatalogLogoPath(
				{
					...buildMcpServerStatusView({
						setting,
						snapshot: server,
						authorizeLink: {
							appOrigin: oauth.clientOrigin,
							orgSlug:
								input.user.request.org.slug?.trim() || input.user.username,
						},
						oauthCallbackUrl: oauth.callbackUrl,
						oauthClientOrigin: oauth.clientOrigin,
						oauthClientMetadataUrl: oauth.clientMetadataUrl,
					}),
					// A live view can report blocked sign-in even on a ready transport.
					...(server ? {} : { state: 'unknown' }),
					...(setting.hostedListing
						? { hostedListing: setting.hostedListing }
						: {}),
					// Preserve explicit absence on website status. Public capability
					// results keep their original optional fields.
					oauthScopes: server?.oauthScopes,
					allowedTools: server?.allowedTools,
					autoLogoPath: buildMcpServerAutoLogoPath(setting),
					oauthClientId: server?.oauthClientId ?? null,
					...(server
						? {
								exposable: {
									prompts: (server.prompts ?? []).map((item) => item.name),
									resources: (server.resources ?? []).map((item) => item.uri),
									resourceTemplates: (server.resourceTemplates ?? []).map(
										(item) => item.uriTemplate,
									),
								},
							}
						: {}),
				},
				marks,
			)
		}),
		savedPackages: savedPackages.map((entry) => ({
			id: entry.id,
			kodyId: entry.kodyId,
		})),
	}
}
