import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	exposedMcpName,
	exposedMcpUri,
	isMcpExposed,
	parseExposedMcpUri,
} from '#worker/mcp-client/exposure.ts'
import { isMcpCallEnvelope } from '#worker/mcp-client/call-envelope.ts'
import { getCachedMcpClientHubReadSnapshot } from '#worker/mcp-client/hub-client.ts'
import type { McpServerOperation } from '#worker/mcp-client/hub-operations.ts'
import { canCallerUseMcpServer } from '#worker/mcp-client/package-access.ts'
import { listEnabledMcpServerRefsCached } from '#worker/mcp-client/settings-service.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { McpRegistrationAgent } from './mcp-registration-agent.ts'

/**
 * Publish the prompts, resources and resource templates a connected MCP
 * server's settings turn on, as prompts and resources of Kody's own /mcp.
 * Remote tools are never published. `prompts/get` and `resources/read`
 * pass through the same door as `kody.mcp[server].$prompts.get`.
 */
export async function registerExposedMcpServers(agent: McpRegistrationAgent) {
	const callerContext = agent.getCallerContext()
	const orgId = callerContext.request?.org.id
	if (!orgId) return
	const env = agent.getEnv()
	try {
		const refs = (await listEnabledMcpServerRefsCached({ env, userId: orgId }))
			// A server locked to packages is not usable from a session.
			.filter(
				(ref) =>
					ref.exposure &&
					canCallerUseMcpServer({
						usageMode: ref.usageMode,
						allowedPackageIds: ref.allowedPackageIds,
						packageId: null,
					}),
			)
		if (refs.length === 0) return
		const snapshot = await getCachedMcpClientHubReadSnapshot({
			env,
			userId: orgId,
		})
		for (const ref of refs) {
			const exposure = ref.exposure ?? null
			const server = snapshot.servers.find(
				(candidate) => candidate.serverId === ref.serverId,
			)
			// A tools-only connection has no prompts or resources to publish.
			if (!server || server.allowedTools) continue
			const run = async (operation: McpServerOperation) => {
				const { runMcpServerOperation } =
					await import('#mcp/capabilities/mcp-server/index.ts')
				const result = await runMcpServerOperation(
					{ env, callerContext, waitUntil: agent.waitUntil },
					{ serverId: ref.serverId, name: ref.name },
					operation,
				)
				if (isMcpCallEnvelope(result)) {
					throw new McpCallerError(
						`MCP server "${ref.name}" asked for input. Answer it from execute with kody.mcp[${JSON.stringify(ref.name)}].${operation.type === 'prompts.get' ? '$prompts.get' : '$resources.read'}.`,
					)
				}
				// The remote server's _meta names that server, not Kody.
				if (result && typeof result === 'object' && '_meta' in result) {
					const { _meta: _remoteMeta, ...rest } = result as Record<
						string,
						unknown
					>
					return rest
				}
				return result
			}
			const read = async (exposedUri: string) => {
				const parsed = parseExposedMcpUri(exposedUri)
				if (!parsed || parsed.serverName !== ref.name) {
					throw new McpCallerError(`Unknown resource "${exposedUri}".`)
				}
				const result = (await run({
					type: 'resources.read',
					uri: parsed.uri,
				})) as { contents?: Array<Record<string, unknown>> }
				return {
					contents: (result.contents ?? []).map((content) => ({
						...content,
						uri:
							typeof content['uri'] === 'string'
								? (exposedMcpUri(ref.name, content['uri']) ?? exposedUri)
								: exposedUri,
					})),
				}
			}
			for (const prompt of server.prompts ?? []) {
				if (!isMcpExposed(exposure, 'prompts', prompt.name)) continue
				const argsSchema = Object.fromEntries(
					(prompt.arguments ?? []).map((argument) => {
						const text = argument.description
							? z.string().describe(argument.description)
							: z.string()
						return [argument.name, argument.required ? text : text.optional()]
					}),
				)
				const hasArgs = Object.keys(argsSchema).length > 0
				agent.server.registerPrompt(
					exposedMcpName(ref.name, prompt.name),
					{
						...(prompt.title ? { title: prompt.title } : {}),
						...(prompt.description ? { description: prompt.description } : {}),
						...(hasArgs ? { argsSchema } : {}),
					},
					(async (args: Record<string, unknown> | undefined) =>
						await run({
							type: 'prompts.get',
							name: prompt.name,
							// Without a schema the first argument is the request
							// context, not prompt arguments.
							args: hasArgs ? (args ?? {}) : {},
						})) as never,
				)
			}
			for (const resource of server.resources ?? []) {
				if (!isMcpExposed(exposure, 'resources', resource.uri)) continue
				const uri = exposedMcpUri(ref.name, resource.uri)
				if (!uri) continue
				agent.server.registerResource(
					exposedMcpName(ref.name, resource.name),
					uri,
					describe(resource),
					async (url: URL | string) => await read(String(url)),
				)
			}
			for (const template of server.resourceTemplates ?? []) {
				if (
					!isMcpExposed(exposure, 'resourceTemplates', template.uriTemplate)
				) {
					continue
				}
				const uriTemplate = exposedMcpUri(ref.name, template.uriTemplate)
				if (!uriTemplate) continue
				agent.server.registerResource(
					exposedMcpName(ref.name, template.name),
					agent.createResourceTemplate(uriTemplate),
					describe(template),
					async (url: URL | string) => await read(String(url)),
				)
			}
		}
	} catch (error) {
		// Kody's own tools and prompts must not depend on a remote server.
		reportHandledError('register-exposed-mcp-servers', error)
	}
}

function describe(item: {
	title?: string
	description?: string
	mimeType?: string
}) {
	return {
		...(item.title ? { title: item.title } : {}),
		...(item.description ? { description: item.description } : {}),
		...(item.mimeType ? { mimeType: item.mimeType } : {}),
	}
}
