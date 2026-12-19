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
import { normalizeOrgSlug } from '#universal/org-binding/url.ts'
import {
	listCatalogSkillResources,
	buildSkillResourcesListResult,
	buildSkillsGetResult,
	buildSkillsListResult,
	loadCallerSkillsCatalog,
	readCatalogSkillResource,
	type WireSkill,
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

function skillWorkspaceUri(uri: string, caller: McpCallerContext) {
	const slug = caller.orgRouting && caller.request?.org.slug
	if (!slug) return uri
	const url = new URL(uri)
	url.searchParams.set('org', slug)
	return url.href
}

function parseSkillWorkspaceUri(uri: string, explicitOrg?: string) {
	const url = URL.parse(uri)
	if (!url?.search) return { uri, org: explicitOrg }
	const org = url.searchParams.get('org')
	if (!org || url.searchParams.size !== 1)
		throw new ProtocolError(-32602, 'Invalid skill URI workspace.')
	if (explicitOrg && normalizeOrgSlug(explicitOrg).replace(/^@/, '') !== org)
		throw new ProtocolError(
			-32602,
			'The skill URI does not match the requested workspace.',
		)
	url.search = ''
	return { uri: url.href, org }
}

function routeWireSkill(skill: WireSkill, caller: McpCallerContext) {
	return {
		...skill,
		uri: skillWorkspaceUri(skill.uri, caller),
		resources: skill.resources.map((resource) => ({
			...resource,
			uri: skillWorkspaceUri(resource.uri, caller),
		})),
	}
}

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
		async (params) => {
			const { catalog, callerContext } = await getCatalog(params.org)
			const result = buildSkillsListResult(catalog)
			return {
				...result,
				skills: result.skills.map((skill) =>
					routeWireSkill(skill, callerContext),
				),
			}
		},
	)
	server.server.setRequestHandler(
		'skills/get',
		{ params: SkillsGetParams },
		async (params) => {
			const { uri, org } = parseSkillWorkspaceUri(params.uri, params.org)
			const { catalog, callerContext } = await getCatalog(org)
			const result = buildSkillsGetResult(catalog, uri)
			return { ...result, skill: routeWireSkill(result.skill, callerContext) }
		},
	)
	server.server.setRequestHandler('resources/list', async () => {
		const { catalog, callerContext } = await getCatalog()
		const result = buildSkillResourcesListResult(catalog)
		return {
			resources: result.resources.map((resource) => ({
				...resource,
				uri: skillWorkspaceUri(resource.uri, callerContext),
			})),
		}
	})
	server.server.setRequestHandler('resources/read', async (request) => {
		const { uri, org } = parseSkillWorkspaceUri(request.params.uri)
		const { catalog, callerContext } = await getCatalog(org)
		const result = await readCatalogSkillResource({
			env,
			callerContext,
			catalog,
			uri,
		})
		const match = listCatalogSkillResources(catalog).find(
			({ resource }) => resource.uri === uri,
		)!
		await recordSkillRead({
			env,
			callerContext,
			channel: 'mcp-resource',
			resource: catalogReadResource(match),
		})
		return {
			contents: result.contents.map((content) => ({
				...content,
				uri: request.params.uri,
			})),
		}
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
