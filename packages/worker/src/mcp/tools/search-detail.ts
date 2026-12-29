import { loadModuleSourceParser } from '#worker/module-source.ts'
import { buildPackageSearchProjection } from '#worker/package-registry/manifest.ts'
import { resolveHostedPackageAppUrl } from '@kody-internal/shared/public-urls.ts'
import { resolvePublicPackageAppLocation } from '#worker/package-app-public-url.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { callerHasRole } from '#mcp/capabilities/access-control.ts'
import { loadBuiltinCapabilityDetail } from '#mcp/capabilities/builtin-domains.ts'
import type { McpRegistrationAgent } from '#mcp/mcp-registration-agent.ts'
import { getPackageAppBaseUrl } from '#worker/app-base-url.ts'
import { loadVisibleGuide } from '#worker/guide-catalog-modules.ts'
import {
	getJoinedIntegration,
	toJoinedIntegrationConfig,
} from '#worker/integrations/service.ts'
import { applySavedPackageForkListingAncestry } from '#worker/community/fork-listing-relation.ts'
import { resolveSavedPackageRefWithCommunityProvenance } from '#worker/package-registry/repo.ts'
import { getPackageNameLeaf } from '#worker/package-registry/package-name.ts'
import { loadPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import {
	AuthorizationError,
	authorizePackageRead,
} from '#worker/authorization/authorize.ts'

import { collectIntegrationPackageSuggestions } from './integration-package-suggestions.ts'
import { parseEntityRef } from './search-format.ts'
import {
	buildMcpServerCatalogIndex,
	buildMcpServerToolIndex,
	findSynthesizedMcpServer,
	findWrappingPackageForMcpServer,
	listSynthesizedMcpServers,
	mcpServerUsage,
} from './search-mcp-servers.ts'
import { countRelatedCapabilityOperations } from './search-related-capabilities.ts'
import type { SearchRowsAndRegistry } from './search-types.ts'

function packageNotFound() {
	return new McpCallerError('Saved package not found for this user.')
}

export async function resolveEntityDetail(input: {
	agent: McpRegistrationAgent
	callerContext: ReturnType<McpRegistrationAgent['getCallerContext']>
	userId: string | null
	username: string | null
	entity: string
	searchRows: SearchRowsAndRegistry
}) {
	const ref = parseEntityRef(input.entity)
	if (ref.section && ref.type !== 'guide' && ref.type !== 'package') {
		throw new McpCallerError(
			'Section fragments are only supported on guide and package entities. Use "guide:{id}#{heading}" or "package:{id}#{subpath}".',
		)
	}
	if (ref.type === 'mcp-server') {
		const server = findSynthesizedMcpServer(
			listSynthesizedMcpServers(input.searchRows.registry),
			ref.id,
		)
		if (!server) {
			throw new McpCallerError('MCP server not found.')
		}
		return {
			type: 'mcp-server' as const,
			id: server.kodyName,
			title: server.serverName,
			description: server.description,
			domain: server.domain,
			kodyName: server.kodyName,
			serverName: server.serverName,
			serverId: server.serverId,
			instructions: server.instructions,
			usage: mcpServerUsage(server.kodyName),
			tools: buildMcpServerToolIndex(server),
			...buildMcpServerCatalogIndex(server),
			wrappingPackage: findWrappingPackageForMcpServer(
				server,
				input.searchRows.packageRows,
			),
		}
	}

	if (ref.type === 'capability') {
		const baseSpec = input.searchRows.registry.capabilitySpecs[ref.id]
		if (!baseSpec) {
			throw new McpCallerError('Capability not found.')
		}
		let spec = baseSpec
		if (!spec.inputTypeDefinition && spec.source === 'builtin') {
			const detail = await loadBuiltinCapabilityDetail(spec.domain, spec.name)
			if (detail) {
				spec = { ...spec, ...detail }
			}
		}
		const relatedOperationCount = countRelatedCapabilityOperations({
			spec,
			registry: input.searchRows.registry,
		})
		return {
			type: 'capability' as const,
			id: ref.id,
			title: spec.name,
			description: spec.description,
			spec,
			...(relatedOperationCount > 0 ? { relatedOperationCount } : {}),
		}
	}

	if (ref.type === 'guide') {
		// Entity lookup: catalog id, slug, or a merged-doc alias.
		const includeAdmin = callerHasRole(input.callerContext, 'admin')
		const { guide, aliasSection } = await loadVisibleGuide(ref.id, {
			includeAdmin,
		})
		const section = ref.section ?? aliasSection
		return {
			type: 'guide' as const,
			id: guide.id,
			title: guide.title,
			description: guide.summary,
			body: guide.body,
			slug: guide.slug,
			category: guide.category,
			provider: guide.provider,
			lastVerified: guide.lastVerified,
			...(section ? { section } : {}),
		}
	}

	if (!input.userId) {
		throw new McpCallerError(
			'Authentication required to access saved user entities.',
		)
	}

	if (ref.type === 'package') {
		const env = input.agent.getEnv()
		const loadedOwnRecord = await resolveSavedPackageRefWithCommunityProvenance(
			env.APP_DB,
			{
				userId: input.userId,
				ref: ref.id,
			},
		)
		const [record] = loadedOwnRecord
			? await applySavedPackageForkListingAncestry({
					env,
					records: [loadedOwnRecord],
				})
			: [null]
		if (!record) {
			throw packageNotFound()
		}
		// A package the caller cannot read reads exactly as a missing one.
		await authorizePackageRead(
			{ env, request: input.callerContext.request },
			{ id: record.id, userId: record.userId, label: record.name },
		).catch((error: unknown) => {
			if (error instanceof AuthorizationError) throw packageNotFound()
			throw error
		})
		const loaded = await loadPackageSourceBySourceId({
			env,
			baseUrl: input.callerContext.baseUrl,
			userId: input.userId,
			sourceId: record.sourceId,
		})
		const packageAppOrigin = getPackageAppBaseUrl({ env })
		const ownerUsername = input.username
		const hostedKodyId = getPackageNameLeaf(record.name)
		return {
			type: 'package' as const,
			id: record.kodyId,
			title: record.name,
			description: record.description,
			record,
			manifest: loaded.manifest,
			files: loaded.files,
			exports: buildPackageSearchProjection(loaded.manifest, {
				files: loaded.files,
				parser: await loadModuleSourceParser(),
			}).exports,
			publishedCommit: loaded.source?.published_commit ?? null,
			baseUrl: input.callerContext.baseUrl,
			ownerUsername,
			listingAhead: record.listingAhead ?? null,
			hostedUrl:
				record.hasApp && ownerUsername
					? ((
							await resolvePublicPackageAppLocation({
								env,
								username: ownerUsername,
								kodyId: hostedKodyId,
							})
						)?.hostedUrl ??
						resolveHostedPackageAppUrl({
							packageAppBaseUrl: packageAppOrigin,
							appBaseUrl: input.callerContext.baseUrl,
							username: ownerUsername,
							kodyId: hostedKodyId,
						}))
					: null,
			...(ref.section ? { section: ref.section } : {}),
		}
	}

	if (ref.type === 'integration') {
		const joined = await getJoinedIntegration({
			env: input.agent.getEnv(),
			userId: input.userId,
			name: ref.id,
		})
		const visible =
			joined &&
			input.searchRows.userIntegrationRows.some(
				(row) => row.connection.name === joined.connection.name,
			)
		if (!joined || !visible) {
			throw new McpCallerError('Saved integration not found for this user.')
		}
		const config = toJoinedIntegrationConfig(joined)
		const relatedPackageSuggestions =
			await collectIntegrationPackageSuggestions({
				env: input.agent.getEnv(),
				baseUrl: input.callerContext.baseUrl,
				integration: config,
				packageRows: input.searchRows.packageRows,
			})
		return {
			type: 'integration' as const,
			id: config.name,
			title: config.name,
			description:
				joined.connection.description.trim() ||
				`Saved OAuth integration configuration (${config.flow} flow).`,
			config,
			...(relatedPackageSuggestions.length > 0
				? { relatedPackageSuggestions }
				: {}),
		}
	}

	const row = input.searchRows.userSecretRows.find(
		(secret) => secret.name === ref.id,
	)
	if (!row) {
		throw new McpCallerError('Secret not found for this user.')
	}
	return {
		type: 'secret' as const,
		id: row.name,
		title: row.name,
		description: row.description,
		row,
	}
}
