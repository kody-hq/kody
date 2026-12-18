/**
 * Host-side config read behind `createAuthenticatedFetch(name)`. Not a
 * capability (no search, Open API, or MCP tool). It answers exactly like the
 * public `integrationGet` run-org read, except that when the run org has no
 * connection of that name it may return the actor's own personal connection
 * granted to the run org: the same set, with the same checks, the
 * integration-token gateway resolves. Non-secret config only; tokens stay
 * host-side.
 */
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import {
	authorizePersonalIntegrationLookup,
	findIntegrationLookupByName,
} from '#worker/credentials/oauth-resolvers.ts'
import type { PackageStamp } from '#worker/credentials/package-stamp.ts'
import { assertCanUseIntegration } from '#worker/integrations/package-access.ts'
import { getIntegration } from '#worker/integrations/service.ts'
import { assertCallerCanAccessCapability } from '#mcp/capabilities/access-control.ts'
import {
	requireMcpUser,
	requireMcpRequest,
} from '#mcp/capabilities/meta/require-user.ts'
import type { Capability } from '#mcp/capabilities/types.ts'
import { canonicalIntegrationName } from './integration-shared.ts'
import { resolveOAuthHostEditHref } from '#worker/credentials/oauth-host-edit-href.ts'
import type { AuthFailureDetectionRule } from '#worker/integrations/auth-failure-detection-match.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'

export type IntegrationRuntimeConfig = {
	name: string
	apiBaseUrl: string | null
	requiredHosts: Array<string>
	/** Null for a built-in connection whose hosts cannot be edited. */
	editHostsHref?: string | null
	authFailureDetection?: AuthFailureDetectionRule | null
}

async function toRuntimeConfig(
	integration: {
		name: string
		apiBaseUrl?: string | null
		requiredHosts?: Array<string>
		authFailureDetection?: AuthFailureDetectionRule | null
		credentialId?: string
		platform?: boolean
	} | null,
	callerContext: McpCallerContext,
	db: D1Database,
	ownerId: OwnerId,
): Promise<IntegrationRuntimeConfig | null> {
	if (!integration) return null
	const editHostsHref = integration.credentialId
		? await resolveOAuthHostEditHref({
				db,
				ownerId,
				credentialId: integration.credentialId,
				request: callerContext.request,
				baseUrl: callerContext.baseUrl,
				builtIn: integration.platform === true,
			})
		: undefined
	return {
		name: integration.name,
		apiBaseUrl: integration.apiBaseUrl ?? null,
		requiredHosts: [...(integration.requiredHosts ?? [])],
		...(editHostsHref !== undefined ? { editHostsHref } : {}),
		...(integration.authFailureDetection
			? { authFailureDetection: integration.authFailureDetection }
			: {}),
	}
}

async function readGrantedPersonalConfig(input: {
	env: Env
	callerContext: McpCallerContext
	integrationGet: Capability
	packageStamp: PackageStamp | null
	name: string
}): Promise<IntegrationRuntimeConfig | null> {
	const { env, callerContext, name } = input
	const request = callerContext.request ?? null
	const orgId = requireMcpRequest(callerContext).org.id
	const lookup = await findIntegrationLookupByName({
		env,
		orgId,
		actor: request,
		name,
	})
	if (lookup.owner !== 'personal' || !lookup.credentialId) return null
	requireMcpUser(callerContext)
	await assertCallerCanAccessCapability(callerContext, input.integrationGet, {
		env,
	})
	try {
		// The gateway resolver's personal checks: integration:use token scope,
		// live grant to the run org, actor is the owner, live org binding.
		await authorizePersonalIntegrationLookup({
			env,
			orgId,
			actor: request,
			credentialId: lookup.credentialId,
			name,
		})
	} catch (error) {
		// Answer exactly as the run-org read does, without hinting the personal
		// connection exists.
		if (error instanceof AuthorizationError) return null
		throw error
	}
	await assertCanUseIntegration({
		env,
		baseUrl: callerContext.baseUrl,
		userId: lookup.ownerId,
		name,
		packageId: input.packageStamp?.packageId ?? null,
	})
	return toRuntimeConfig(
		await getIntegration({ env, userId: lookup.ownerId, name }),
		callerContext,
		env.APP_DB,
		lookup.ownerId,
	)
}

export async function readIntegrationRuntimeConfig(input: {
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
}): Promise<{ integration: IntegrationRuntimeConfig | null }> {
	const { env, callerContext, integrationGet, packageStamp, args } = input
	const rawName = (args as { name?: unknown } | null)?.name
	if (typeof rawName === 'string' && rawName.trim()) {
		const personal = await readGrantedPersonalConfig({
			env,
			callerContext,
			integrationGet,
			packageStamp,
			name: canonicalIntegrationName(rawName),
		})
		if (personal) return { integration: personal }
	}
	const result = (await integrationGet.handler(
		(args ?? {}) as Record<string, unknown>,
		{ env, callerContext },
	)) as { integration?: Parameters<typeof toRuntimeConfig>[0] }
	return {
		integration: await toRuntimeConfig(
			result.integration ?? null,
			callerContext,
			env.APP_DB,
			requireMcpRequest(callerContext).org.id,
		),
	}
}
