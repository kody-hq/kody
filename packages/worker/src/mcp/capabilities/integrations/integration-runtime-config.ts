import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import {
	authorizePersonalIntegrationLookup,
	findIntegrationLookupByName,
} from '#worker/credentials/oauth-resolvers.ts'
import type { PackageStamp } from '#worker/credentials/package-stamp.ts'
import { assertCanUseIntegration } from '#worker/integrations/package-access.ts'
import { getIntegration } from '#worker/integrations/service.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { assertCallerCanAccessCapability } from '#mcp/capabilities/access-control.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import type { Capability } from '#mcp/capabilities/types.ts'
import { canonicalIntegrationName } from './integration-shared.ts'

export type IntegrationRuntimeConfig = {
	name: string
	apiBaseUrl: string | null
	requiredHosts: Array<string>
}

function toRuntimeConfig(
	integration: {
		name: string
		apiBaseUrl?: string | null
		requiredHosts?: Array<string>
	} | null,
): IntegrationRuntimeConfig | null {
	if (!integration) return null
	return {
		name: integration.name,
		apiBaseUrl: integration.apiBaseUrl ?? null,
		requiredHosts: [...(integration.requiredHosts ?? [])],
	}
}

const readGrantedPersonalConfig: (input: {
	env: Env
	callerContext: McpCallerContext
	integrationGet: Capability
	packageStamp: PackageStamp | null
	name: string
}) => Effect.Effect<IntegrationRuntimeConfig | null, unknown> = Effect.fn(
	'integrations.integration-runtime-config.readGrantedPersonalConfig',
)(function* (input: {
	env: Env
	callerContext: McpCallerContext
	integrationGet: Capability
	packageStamp: PackageStamp | null
	name: string
}) {
	const { env, callerContext, name } = input
	const request = callerContext.request ?? null
	const orgId = ownerIdFromCaller(callerContext)
	const lookup = yield* legacy('findIntegrationLookupByName', () =>
		findIntegrationLookupByName({
			env,
			orgId,
			actor: request,
			name,
		}),
	)
	if (lookup.owner !== 'personal' || !lookup.credentialId) return null
	requireMcpUser(callerContext)
	yield* assertCallerCanAccessCapability(callerContext, input.integrationGet, {
		env,
	})
	{
		const tryExit = yield* Effect.exit(
			Effect.gen(function* () {
				// The gateway resolver's personal checks: integration:use token scope,
				// live grant to the run org, actor is the owner, live org binding.
				yield* legacy('authorizePersonalIntegrationLookup', () =>
					authorizePersonalIntegrationLookup({
						env,
						orgId,
						actor: request,
						credentialId: lookup.credentialId,
						name,
					}),
				)
			}),
		)
		if (Exit.isFailure(tryExit)) {
			if (Cause.hasInterrupts(tryExit.cause))
				return yield* Effect.failCause(tryExit.cause)
			const error = Cause.squash(tryExit.cause)

			// Answer exactly as the run-org read does, without hinting the personal
			// connection exists.
			if (error instanceof AuthorizationError) return null
			return yield* Effect.fail(error)
		}
	}
	yield* legacy('assertCanUseIntegration', () =>
		assertCanUseIntegration({
			env,
			baseUrl: callerContext.baseUrl,
			userId: lookup.ownerId,
			name,
			packageId: input.packageStamp?.packageId ?? null,
		}),
	)
	return toRuntimeConfig(
		yield* legacy('getIntegration', () =>
			getIntegration({ env, userId: lookup.ownerId, name }),
		),
	)
})

export const readIntegrationRuntimeConfig: (input: {
	env: Env
	callerContext: McpCallerContext
	/** The public run-org read; every other answer comes from it unchanged. */
	integrationGet: Capability
	/**
	 * The package this read acts as, the same stamp the token gateway and
	 * refresh use. Required so a caller cannot silently drop it (#4889).
	 */
	packageStamp: PackageStamp | null
	args: unknown
}) => Effect.Effect<{ integration: IntegrationRuntimeConfig | null }, unknown> =
	Effect.fn(
		'integrations.integration-runtime-config.readIntegrationRuntimeConfig',
	)(function* (input: {
		env: Env
		callerContext: McpCallerContext
		/** The public run-org read; every other answer comes from it unchanged. */
		integrationGet: Capability
		/**
		 * The package this read acts as, the same stamp the token gateway and
		 * refresh use. Required so a caller cannot silently drop it (#4889).
		 */
		packageStamp: PackageStamp | null
		args: unknown
	}) {
		const { env, callerContext, integrationGet, packageStamp, args } = input
		const rawName = (args as { name?: unknown } | null)?.name
		if (typeof rawName === 'string' && rawName.trim()) {
			const personal = yield* readGrantedPersonalConfig({
				env,
				callerContext,
				integrationGet,
				packageStamp,
				name: canonicalIntegrationName(rawName),
			})
			if (personal) return { integration: personal }
		}
		const result = (yield* integrationGet.handler(
			(args ?? {}) as Record<string, unknown>,
			{ env, callerContext },
		)) as { integration?: Parameters<typeof toRuntimeConfig>[0] }
		return { integration: toRuntimeConfig(result.integration ?? null) }
	})
