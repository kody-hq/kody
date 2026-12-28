/**
 * Resolver for a connected MCP server. The server row id is the credential
 * id. The handle exposes `callTool`; the hub holds the connection's tokens.
 * Each invocation of that handle writes one `mcp.call` audit row. The
 * connection decision stays on the door's single `credential.resolve` row.
 */
import {
	callMcpServerTool,
	operateMcpServer,
} from '#worker/mcp-client/hub-client.ts'
import {
	mcpHubOperationMethods,
	type McpHubOperationMethod,
} from '#worker/mcp-client/hub-operations.ts'
import { assertCanUseMcpServer } from '#worker/mcp-client/package-access.ts'
import {
	mcpCallErrorClass,
	mcpCallOutcomeFromResult,
	scheduleMcpCallAudit,
	type McpCallAuditOutcome,
} from './mcp-call-audit.ts'
import {
	authorizeActorUse,
	type CredentialResolver,
} from './credential-resolver.ts'

export const mcpConnectionResolver: CredentialResolver<'mcp-connection'> = {
	auditSubject: (credential) => ({
		use: credential.use,
		resourceType: 'mcp-server',
		name: credential.serverName,
		credentialId: credential.serverId,
		details: { serverId: credential.serverId },
	}),
	async resolve(call) {
		const { input, credential } = call
		return {
			async authorize() {
				await authorizeActorUse(call, credential.serverId)
				await assertCanUseMcpServer({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.orgId,
					serverId: credential.serverId,
					serverName: credential.serverName,
					packageId: input.packageStamp?.packageId ?? null,
				})
			},
			async apply() {
				const caller = { packageId: input.packageStamp?.packageId ?? null }
				const auditor = (method: McpHubOperationMethod, toolName?: string) => {
					const startedAt = performance.now()
					return (outcome: McpCallAuditOutcome) => {
						scheduleMcpCallAudit({
							env: input.env,
							orgId: input.orgId,
							actor: input.actor,
							packageStamp: input.packageStamp,
							serverId: credential.serverId,
							serverName: credential.serverName,
							method,
							...(toolName === undefined ? {} : { toolName }),
							durationMs: performance.now() - startedAt,
							outcome,
						})
					}
				}
				return {
					async operate({ operation, accept }) {
						const isTool = operation.type === 'tools.call'
						const audit = auditor(
							isTool ? 'tools/call' : mcpHubOperationMethods[operation.type],
							isTool ? operation.toolName : undefined,
						)
						try {
							const result = isTool
								? await callMcpServerTool({
										env: input.env,
										userId: input.orgId,
										waitUntil: credential.waitUntil,
										serverId: credential.serverId,
										toolName: operation.toolName,
										args: operation.args,
										caller,
										resume: operation.resume,
										responses: operation.responses,
									})
								: await operateMcpServer({
										env: input.env,
										userId: input.orgId,
										waitUntil: credential.waitUntil,
										serverId: credential.serverId,
										caller,
										operation,
									})
							accept?.(result)
							audit(mcpCallOutcomeFromResult(result))
							return result
						} catch (error) {
							audit({ result: 'failure', errorClass: mcpCallErrorClass(error) })
							throw error
						}
					},
					async callTool(toolCall) {
						const audit = auditor('tools/call', toolCall.toolName)
						try {
							const result = await callMcpServerTool({
								env: input.env,
								userId: input.orgId,
								waitUntil: credential.waitUntil,
								serverId: credential.serverId,
								toolName: toolCall.toolName,
								args: toolCall.args,
								caller,
							})
							// A caller's accept() can still reject the payload
							// (malformed or oversized content). That rejection
							// is the outcome the caller sees, so it is the
							// audit result. accept() must not keep the body.
							toolCall.accept?.(result)
							audit(mcpCallOutcomeFromResult(result))
							return result
						} catch (error) {
							audit({
								result: 'failure',
								errorClass: mcpCallErrorClass(error),
							})
							throw error
						}
					},
				}
			},
		}
	},
	isFound: () => true,
}
