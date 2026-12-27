import { isMcpCallEnvelope } from '#worker/mcp-client/call-envelope.ts'
import type { McpServerOperation } from '#worker/mcp-client/hub-operations.ts'
import {
	type CapabilityContext,
	type Capability,
	type DomainSpec,
} from '#mcp/capabilities/types.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import type { McpServerRef } from '@kody-internal/shared/mcp-servers.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineCapability } from '#mcp/capabilities/define-capability.ts'
import type { CapabilityDomain } from '#mcp/capabilities/domain-metadata.ts'
import {
	defineSynthesizedDomain,
	tokenizeCapabilityKeywords,
} from '#mcp/capabilities/synthesized-domain.ts'
import { assertCredentialUsesDeclared } from '#worker/credentials/credential-need-enforcement.ts'
import { attestedPackageStampFromCaller } from '#worker/credentials/package-stamp.ts'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import {
	mcpServerCapabilityId,
	mcpServerDomainId,
	mcpServerKodyName,
	mcpServerToolName,
} from '#worker/mcp-client/mcp-domain-id.ts'
import {
	formatMcpServerUnavailableMessage,
	getMcpServerStatus,
} from '#worker/mcp-client/status.ts'
import type {
	McpServerSnapshot,
	McpServerToolDescriptor,
} from '#worker/mcp-client/types.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { mcpServerToolAccess } from './tool-access.ts'

type McpServerToolCapabilityBinding = {
	capabilityName: string
	serverId: string
	mcpToolName: string
}

export type SynthesizedMcpServerDomain = {
	domain: DomainSpec
	bindings: Record<string, McpServerToolCapabilityBinding>
}

function buildKeywords(tool: McpServerToolDescriptor, ref: McpServerRef) {
	const words = [
		'mcp',
		'server',
		tool.name,
		tool.title ?? '',
		tool.description ?? '',
		ref.name,
	]
	return tokenizeCapabilityKeywords(words)
}

function createCapabilityFromTool(input: {
	tool: McpServerToolDescriptor
	ref: McpServerRef
}): { capability: Capability; binding: McpServerToolCapabilityBinding } {
	const { tool, ref } = input
	const capabilityName = mcpServerCapabilityId({
		ref,
		toolName: tool.name,
	})
	const kodyName = mcpServerKodyName(ref)
	const cleanToolName = mcpServerToolName(tool.name)
	const binding: McpServerToolCapabilityBinding = {
		capabilityName,
		serverId: ref.serverId,
		mcpToolName: tool.name,
	}
	const capability = defineCapability({
		name: capabilityName,
		...mcpServerToolAccess(ref, tool.annotations),
		description:
			tool.description?.trim() ||
			tool.title?.trim() ||
			`MCP server tool ${tool.name}.`,
		keywords: buildKeywords(tool, ref),
		orgPermission: 'integration:use',
		source: 'mcp-server',
		mcpServer: {
			serverId: ref.serverId,
			serverName: ref.name,
			kodyName,
			mcpToolName: binding.mcpToolName,
			toolName: cleanToolName,
		},
		inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
		...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
		async handler(args, ctx) {
			const { connection, orgUserId } = await connectMcpServer(
				ctx,
				ref,
				`"${ref.name}:${tool.name}"`,
			)
			let wrapped: Record<string, unknown> | undefined
			try {
				const { wrapDownstreamMcpToolResult } =
					await import('#mcp/downstream-mcp-result.ts')
				await connection.callTool({
					toolName: tool.name,
					args: (args ?? {}) as Record<string, unknown>,
					accept(raw) {
						// A request for input or a task handle is Kody's own
						// envelope, not server content.
						if (isMcpCallEnvelope(raw)) {
							wrapped = raw
							return
						}
						wrapped = wrapDownstreamMcpToolResult(raw, {
							kind: 'mcp-server',
							label: `${ref.name}:${tool.name}`,
						})
					},
				})
			} catch (error) {
				// Content rejection already speaks for itself. Hub failures
				// (auth, schema drift, provider 5xx) stay on mcp-event.
				if (error instanceof McpCallerError) throw error
				const status = await getMcpServerStatus({
					env: ctx.env,
					userId: orgUserId,
					ref,
				}).catch((statusError: unknown) => {
					reportHandledError('mcp-server-capability-status-read', statusError)
					return null
				})
				if (status && (!status.ready || status.toolCount === 0)) {
					throw new McpCallerError(formatMcpServerUnavailableMessage(status), {
						cause: error,
					})
				}
				const message =
					error instanceof Error ? error.message : 'Unknown MCP server error.'
				throw new McpCallerError(
					`MCP server capability "${ref.name}:${tool.name}" failed: ${message}`,
					{ cause: error },
				)
			}
			if (!wrapped) {
				throw new McpCallerError(
					`MCP server capability "${ref.name}:${tool.name}" failed: the tool result was not accepted.`,
				)
			}
			return wrapped
		},
	})

	return { capability, binding }
}

/**
 * The one way a capability reaches a connected server: the package stamp,
 * the declared-use check and the credential door, in that order.
 */
async function connectMcpServer(
	ctx: CapabilityContext,
	ref: McpServerRef,
	label: string,
) {
	const orgUserId = requireMcpRequest(ctx.callerContext).org.id
	if (!orgUserId) {
		throw new McpCallerError(
			`MCP server capability ${label} requires an authenticated user.`,
		)
	}
	// Package exports imported into execute run under the execute
	// callerContext (no storageContext.packageId). The bundler stamp
	// installs ALS secret authority for the callee package id; honor
	// that so resourceLock grants still allow the approved package.
	// A local `kody.mcp.*` hop acts as its verified package binding,
	// claimed. Otherwise the stamp is attested from the host run.
	const packageStamp =
		ctx.localPackageStamp ??
		attestedPackageStampFromCaller({
			storageContext: ctx.callerContext.storageContext,
		}).packageStamp
	// Literal kody.mcp.SERVER names are stamp keys. The connection
	// itself is not checked at the door: client callTool sets
	// serverName to the credential display name, which can differ.
	if (packageStamp?.packageId) {
		await assertCredentialUsesDeclared({
			env: ctx.env,
			request: ctx.callerContext.request,
			orgId: orgUserId,
			packageId: packageStamp.packageId,
			references: [{ use: 'key', key: ref.name }],
		})
	}
	const connection = await resolveCredential({
		env: ctx.env,
		orgId: orgUserId,
		actor: ctx.callerContext.request,
		packageStamp,
		baseUrl: ctx.callerContext.baseUrl,
		credential: {
			use: 'mcp-connection',
			serverId: ref.serverId,
			serverName: ref.name,
			waitUntil: ctx.waitUntil,
		},
	})
	return { connection, orgUserId }
}

/**
 * Prompts, resources, watches, change polls, tasks, events and resumed
 * tool calls from `kody.mcp["server"].$...`. Same door as a tool call.
 */
export async function runMcpServerOperation(
	ctx: CapabilityContext,
	ref: McpServerRef,
	operation: McpServerOperation,
): Promise<unknown> {
	const label = `"${ref.name}" ${operation.type}`
	const { connection } = await connectMcpServer(ctx, ref, label)
	const {
		maxUntrustedMcpTextPayloadBytes,
		wrapDownstreamMcpToolResult: wrapToolResult,
	} = await import('#mcp/downstream-mcp-result.ts')
	let accepted: unknown
	try {
		await connection.operate({
			operation,
			accept(raw) {
				if (isMcpCallEnvelope(raw)) {
					accepted = raw
					return
				}
				if (operation.type === 'tools.call') {
					accepted = wrapToolResult(raw as never, {
						kind: 'mcp-server',
						label: `${ref.name}:${operation.toolName}`,
					})
					return
				}
				if (
					operation.type === 'tasks.get' ||
					operation.type === 'tasks.wait' ||
					operation.type === 'tasks.cancel'
				) {
					// A finished task is the tool's result, so it reads the
					// same as a tool that answered directly.
					accepted = wrapToolResult(raw as never, {
						kind: 'mcp-server',
						label: `${ref.name}:task ${operation.taskId}`,
					})
					return
				}
				// Prompt messages and resource contents are server data. They
				// get the same size ceiling as tool content and nothing else.
				const bytes = new TextEncoder().encode(JSON.stringify(raw)).length
				if (bytes > maxUntrustedMcpTextPayloadBytes) {
					throw new McpCallerError(
						`MCP server ${label} returned ${bytes.toLocaleString()} bytes, over the limit of ${maxUntrustedMcpTextPayloadBytes.toLocaleString()}.`,
					)
				}
				accepted = raw
			},
		})
	} catch (error) {
		if (error instanceof McpCallerError) throw error
		const message =
			error instanceof Error ? error.message : 'Unknown MCP server error.'
		throw new McpCallerError(`MCP server ${label} failed: ${message}`, {
			cause: error,
		})
	}
	return accepted
}

export function synthesizeMcpServerToolDomain(input: {
	ref: McpServerRef
	snapshot: McpServerSnapshot | null
}): SynthesizedMcpServerDomain | null {
	const { ref, snapshot } = input
	if (!snapshot || snapshot.state !== 'ready') return null
	const prompts = snapshot.prompts ?? []
	const resources = snapshot.resources ?? []
	const resourceTemplates = snapshot.resourceTemplates ?? []
	// A server may offer only prompts or resources and still be worth finding.
	if (
		snapshot.tools.length === 0 &&
		prompts.length === 0 &&
		resources.length === 0 &&
		resourceTemplates.length === 0
	) {
		return null
	}

	const domainId = mcpServerDomainId(ref)
	const domainIdForCapabilities: CapabilityDomain = domainId

	const domainDescription =
		snapshot.instructions?.trim() ||
		`Capabilities discovered from the connected MCP server "${ref.name}".`

	const capabilities: Array<Capability> = []
	const bindings: Record<string, McpServerToolCapabilityBinding> = {}

	for (const tool of snapshot.tools) {
		const { capability, binding } = createCapabilityFromTool({
			tool,
			ref,
		})
		capabilities.push(capability)
		bindings[binding.capabilityName] = binding
	}

	return {
		domain: defineSynthesizedDomain({
			name: domainIdForCapabilities,
			description: domainDescription,
			keywords: ['mcp', 'integration'],
			capabilities,
			mcpServer: {
				serverId: ref.serverId,
				serverName: ref.name,
				kodyName: mcpServerKodyName(ref),
				prompts: prompts.map(({ name, description }) => ({
					name,
					...(description ? { description } : {}),
				})),
				resources: resources.map(({ uri, name, description }) => ({
					uri,
					name,
					...(description ? { description } : {}),
				})),
				resourcesTruncated: snapshot.resourcesTruncated === true,
				resourceTemplates: resourceTemplates.map(
					({ uriTemplate, name, description }) => ({
						uriTemplate,
						name,
						...(description ? { description } : {}),
					}),
				),
			},
		}),
		bindings,
	}
}
