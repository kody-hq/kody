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
import {
	deleteSecret,
	disconnectSecret,
	findSecret,
} from '#mcp/secrets/service.ts'
import { secretScopeValues } from '#mcp/secrets/types.ts'
import { authorizeSecret } from './authorize-secret.ts'
import { assertPackageScopedSecretWriteAvailable } from './package-scoped-secret-write.ts'

export const secretDeleteCapability = defineDomainCapability(
	capabilityDomainNames.secrets,
	{
		name: 'secretDelete',
		contextRuns: 'deny',
		orgPermission: 'secret:delete',
		description:
			'Delete an existing secret reference for the signed-in user: removes the credential row and every record of it (including placement and grants). Plaintext values stay hidden. Distinct from secretDisconnect, which clears only the value and keeps the row. Prefer secretDisconnect for package Connect/Disconnect flows that should preserve placement. When a package runtime calls this on a package-scope secret, the platform disconnects instead of deleting so existing package Disconnect code keeps placement.',
		keywords: ['secret', 'delete', 'remove', 'revoke', 'credential'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: z.object({
			name: z.string().min(1).describe('Secret name to delete.'),
			scope: z
				.enum(secretScopeValues)
				.describe('Scope that owns the secret being deleted.'),
		}),
		outputSchema: z.object({
			deleted: z.boolean(),
		}),
		handler: (args, ctx) =>
			runEdge(
				Effect.fn('secret-delete.secretDelete')(function* () {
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
					// Package-runtime Disconnect historically called secretDelete on
					// package-scope secrets. Map that to disconnect so placement survives.
					const packageRuntimeDisconnect =
						args.scope === 'package' && Boolean(authorityPackageId)
					yield* authorizeSecret(
						ctx,
						packageRuntimeDisconnect ? 'secret:write' : 'secret:delete',
						{
							name: args.name,
							scope: args.scope,
							storageContext,
						},
					)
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
					if (packageRuntimeDisconnect) {
						const disconnected = yield* legacy('disconnectSecret', () =>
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
						)
						return { deleted: disconnected }
					}
					return {
						deleted: yield* legacy('deleteSecret', () =>
							deleteSecret({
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
