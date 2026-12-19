import {
	catalogReadResource,
	recordSkillRead,
} from '#worker/package-registry/skill-read-events.ts'
import { ProtocolError, type McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import {
	mcpWorkspaceField,
	resolveMcpCallWorkspace,
} from '#mcp/call-workspace.ts'
import { ApiError } from '#worker/open-api/errors.ts'
import {
	listCatalogSkillResources,
	buildSkillResourcesListResult,
	buildSkillsGetResult,
	buildSkillsListResult,
	loadCallerSkillsCatalog,
	readCatalogSkillResource,
} from './skills-catalog.ts'
import {
	clientAdvertisesSkillsExtension,
	skillsExtensionId,
} from './skills-extension.ts'

const SkillsListParams = z.object({
	cursor: z.string().optional(),
	org: mcpWorkspaceField,
})
const SkillsGetParams = z.object({ uri: z.string(), org: mcpWorkspaceField })

/**
 * Registers the Skills-over-MCP (SEP-2640) surface on a per-request server:
 * the extension capability, `skills/list`, `skills/get`, and the `skill://`
 * `resources/list` / `resources/read` handlers. Callers must already have
 * checked the feature flag and the client's extension support; use
 * {@link registerPackageSkillsExtensionWhenEnabled} for the gated entry point.
 *
 * The caller's catalog is loaded lazily and at most once per request.
 */
function registerPackageSkillsExtension(input: {
	server: McpServer
	env: Env
	callerContext: McpCallerContext
}) {
	const { server, env, callerContext } = input
	let catalogPromise: Promise<{
		callerContext: McpCallerContext
		catalog: Awaited<ReturnType<typeof loadCallerSkillsCatalog>>
	}> | null = null
	const getCatalog = (org?: string) => {
		catalogPromise ??= (async () => {
			let routedCaller: McpCallerContext
			try {
				routedCaller = await resolveMcpCallWorkspace(env, callerContext, org)
			} catch (error) {
				if (!(error instanceof ApiError)) throw error
				throw new ProtocolError(-32602, error.message, error.toBody().error)
			}
			return {
				callerContext: routedCaller,
				catalog: await loadCallerSkillsCatalog({
					env,
					callerContext: routedCaller,
				}),
			}
		})()
		return catalogPromise
	}

	server.server.registerCapabilities({
		resources: {},
		extensions: { [skillsExtensionId]: {} },
	})
	server.server.setRequestHandler(
		'skills/list',
		{ params: SkillsListParams },
		async (params) =>
			buildSkillsListResult((await getCatalog(params.org)).catalog),
	)
	server.server.setRequestHandler(
		'skills/get',
		{ params: SkillsGetParams },
		async (params) =>
			buildSkillsGetResult((await getCatalog(params.org)).catalog, params.uri),
	)
	server.server.setRequestHandler('resources/list', async () =>
		buildSkillResourcesListResult((await getCatalog()).catalog),
	)
	server.server.setRequestHandler('resources/read', async (request) => {
		const { catalog, callerContext } = await getCatalog()
		const result = await readCatalogSkillResource({
			env,
			callerContext,
			catalog,
			uri: request.params.uri,
		})
		const match = listCatalogSkillResources(catalog).find(
			({ resource }) => resource.uri === request.params.uri,
		)!
		await recordSkillRead({
			env,
			callerContext,
			channel: 'mcp-resource',
			resource: catalogReadResource(match),
		})
		return result
	})
}

/**
 * Progressive enhancement: registers the skills extension only when the
 * client declared the extension in its per-request capabilities.
 */
export function registerPackageSkillsExtensionWhenEnabled(input: {
	server: McpServer
	env: Env
	callerContext: McpCallerContext
	parsedBody: unknown
}) {
	if (!clientAdvertisesSkillsExtension(input.parsedBody)) return false
	registerPackageSkillsExtension(input)
	return true
}
