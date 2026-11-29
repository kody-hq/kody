// effect-edge: MCP capability handler must return a Promise
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import { orgAuditWriterFromCaller } from '#worker/orgs/org-audit.ts'
import { assertPackageCanAccessResolvedSecret } from '#mcp/secrets/package-access.ts'
import { secretPageOrgSlugFromCaller } from '#mcp/secrets/package-approval-url.ts'
import { resolveCallerSecretAuthority } from '#mcp/secrets/secret-authority.ts'
import { disconnectSecret, findSecret } from '#mcp/secrets/service.ts'
import { secretScopeValues } from '#mcp/secrets/types.ts'
import { authorizeSecret } from './authorize-secret.ts'
import { assertPackageScopedSecretWriteAvailable } from './package-scoped-secret-write.ts'

export const secretDisconnectCapability = defineDomainCapability(
	capabilityDomainNames.secrets,
	{
		name: 'secretDisconnect',
		contextRuns: 'deny',
		orgPermission: 'secret:write',
		description:
			'Disconnect a secret: clear its value but keep the credential row, placement, hosts, and grants. Reconnect with secretSet (same name) to restore the value into the same row. Distinct from secretDelete, which removes the credential and every record of it. Package Connect/Disconnect uses secretDisconnect on package-scope secrets; package-runtime secretDelete on package scope also disconnects.',
		keywords: [
			'secret',
			'disconnect',
			'clear',
			'credential',
			'placement',
			'reconnect',
		],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			name: z.string().min(1).describe('Secret name to disconnect.'),
			scope: z
				.enum(secretScopeValues)
				.describe('Scope that owns the secret being disconnected.'),
		}),
		outputSchema: z.object({
			disconnected: z.boolean(),
		}),
		handler: (args, ctx) =>
			runEdge(
				Effect.fn('secret-disconnect.secretDisconnect')(function* () {
					yield* Effect.try({
						try: () => requireMcpUser(ctx.callerContext),
						catch: (error) => error,
					})
					const { authorityPackageId, storageContext } =
						resolveCallerSecretAuthority({
							storageContext: ctx.callerContext.storageContext,
						})
					yield* Effect.try({
						try: () =>
							assertPackageScopedSecretWriteAvailable({
								scope: args.scope,
								storageContext,
							}),
						catch: (error) => error,
					})
					yield* authorizeSecret(ctx, 'secret:write', {
						name: args.name,
						scope: args.scope,
						storageContext,
					})
					if (args.scope === 'user' && authorityPackageId) {
						const existing = yield* legacy('findSecret', () =>
							findSecret({
								env: ctx.env,
								userId: ownerIdFromCaller(ctx.callerContext),
								name: args.name,
								scope: 'user',
								storageContext,
							}),
						)
						if (existing.found) {
							yield* legacy('assertPackageCanAccessResolvedSecret', () =>
								assertPackageCanAccessResolvedSecret({
									env: ctx.env,
									baseUrl: ctx.callerContext.baseUrl,
									orgSlug: secretPageOrgSlugFromCaller(ctx.callerContext),
									userId: ownerIdFromCaller(ctx.callerContext),
									storageContext,
									authorityPackageId,
									secretName: args.name,
									resolved: existing,
									intent: 'mutate',
								}),
							)
						}
					}
					return {
						disconnected: yield* legacy('disconnectSecret', () =>
							disconnectSecret({
								env: ctx.env,
								audit:
									args.scope === 'user'
										? orgAuditWriterFromCaller(ctx.env, ctx.callerContext)
										: null,
								userId: ownerIdFromCaller(ctx.callerContext),
								name: args.name,
								scope: args.scope,
								storageContext,
							}),
						),
					}
				})(),
			),
	},
)
