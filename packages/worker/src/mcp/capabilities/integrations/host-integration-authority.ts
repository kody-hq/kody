// effect-edge: host integration authority methods must return Promises
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { HostIntegrationAuthority } from '#mcp/execute-modules/kody-runtime-utils.ts'
import { getCapabilityRegistryForContext } from '#mcp/capabilities/registry.ts'
import type { PackageStamp } from '#worker/credentials/package-stamp.ts'
import { readIntegrationRuntimeConfig } from './integration-runtime-config.ts'
import { refreshIntegrationTokenForPackage } from './integration-token-refresh.ts'

/**
 * Host-side `createAuthenticatedFetch` authority: config read and token
 * refresh, both acting as `packageStamp`. Callers pass the same stamp the
 * token gateway uses (attested in hosted runs, the verified local binding as
 * claimed in `execute --local`), so a retry cannot drop it (#4889).
 */
export function createHostIntegrationAuthority(input: {
	env: Env
	callerContext: McpCallerContext
	waitUntil?: (promise: Promise<unknown>) => void
	packageStamp: PackageStamp | null
}): HostIntegrationAuthority {
	const { env, callerContext, packageStamp } = input
	return {
		readConfig(providerName) {
			return runEdge(
				Effect.gen(function* () {
					const { capabilityMap } = yield* getCapabilityRegistryForContext({
						env,
						callerContext,
					})
					const integrationGet = capabilityMap.integrationGet
					if (!integrationGet) {
						return yield* Effect.fail(
							new Error(
								'createAuthenticatedFetch is not available in this sandbox.',
							),
						)
					}
					const { integration } = yield* readIntegrationRuntimeConfig({
						env,
						callerContext,
						integrationGet,
						packageStamp,
						args: { name: providerName },
					})
					return integration
				}),
			)
		},
		refresh: (providerName) =>
			runEdge(
				refreshIntegrationTokenForPackage({
					env,
					callerContext,
					...(input.waitUntil ? { waitUntil: input.waitUntil } : {}),
					packageStamp,
					name: providerName,
				}),
			),
	}
}
