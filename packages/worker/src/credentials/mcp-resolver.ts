/**
 * Resolver for a connected MCP server. The server row id is the credential
 * id. The handle exposes `callTool`; the hub holds the connection's tokens.
 * Each invocation of that handle writes one `mcp.call` audit row. The
 * connection decision stays on the door's single `credential.resolve` row.
 */
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Clock from 'effect/Clock'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { callMcpServerTool } from '#worker/mcp-client/hub-client.ts'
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
	type ResolverCall,
} from './credential-resolver.ts'

export const mcpConnectionResolver: CredentialResolver<'mcp-connection'> = {
	auditSubject: (credential) => ({
		use: credential.use,
		resourceType: 'mcp-server',
		name: credential.serverName,
		credentialId: credential.serverId,
		details: { serverId: credential.serverId },
	}),
	resolve: Effect.fn('mcp-resolver.resolve')(
		(
			call: ResolverCall<{
				use: 'mcp-connection'
				serverId: string
				serverName: string
				waitUntil?: (promise: Promise<unknown>) => void
			}>,
		) =>
			Effect.sync(() => {
				const { input, credential } = call
				return {
					authorize: Effect.fn('mcp-resolver.authorize')(function* () {
						yield* authorizeActorUse(call, credential.serverId)
						yield* legacy('assertCanUseMcpServer', () =>
							assertCanUseMcpServer({
								env: input.env,
								baseUrl: input.baseUrl,
								userId: input.orgId,
								serverId: credential.serverId,
								serverName: credential.serverName,
								packageId: input.packageStamp?.packageId ?? null,
							}),
						)
					}),
					apply: Effect.fn('mcp-resolver.apply')(() =>
						Effect.sync(() => {
							return {
								callTool: Effect.fn('mcp-resolver.callTool')(
									function* (toolCall: {
										toolName: string
										args: Record<string, unknown>
										accept?: (result: CallToolResult) => void
									}) {
										const startedAt = yield* Clock.monotonicTimeNanos
										const audit = (outcome: McpCallAuditOutcome) =>
											Effect.gen(function* () {
												const endedAt = yield* Clock.monotonicTimeNanos
												scheduleMcpCallAudit({
													env: input.env,
													orgId: input.orgId,
													actor: input.actor,
													packageStamp: input.packageStamp,
													serverId: credential.serverId,
													serverName: credential.serverName,
													toolName: toolCall.toolName,
													durationMs: Number(endedAt - startedAt) / 1_000_000,
													outcome,
												})
											})
										return yield* Effect.gen(function* () {
											const result = yield* legacy('callMcpServerTool', () =>
												callMcpServerTool({
													env: input.env,
													userId: input.orgId,
													waitUntil: credential.waitUntil,
													serverId: credential.serverId,
													toolName: toolCall.toolName,
													args: toolCall.args,
												}),
											)
											// A caller's accept() can still reject the payload
											// (malformed or oversized content). That rejection
											// is the outcome the caller sees, so it is the
											// audit result. accept() must not keep the body.
											toolCall.accept?.(result)
											yield* audit(mcpCallOutcomeFromResult(result))
											return result
										}).pipe(
											Effect.catchCauseIf(
												(cause) => !Cause.hasInterruptsOnly(cause),
												(cause) =>
													Effect.gen(function* () {
														const error = Cause.squash(cause)

														yield* audit({
															result: 'failure',
															errorClass: mcpCallErrorClass(error),
														})
														return yield* Effect.fail(error)
													}),
											),
										)
									},
								),
							}
						}),
					),
				}
			}),
	),
	isFound: () => true,
}
