import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	authorize,
	authorizeOrgWide,
	loadResourceListScope,
} from '#worker/authorization/authorize.ts'
import {
	credentialResource,
	missingCredentialResource,
} from '#worker/credentials/credential-ids.ts'
import { findIntegrationCredentialId } from '#worker/integrations/credentials.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'

type IntegrationPermission = Extract<OrgPermission, `integration:${string}`>

/**
 * An OAuth integration is checked as the `credential` resource of the
 * connection `name` names (the key `resolveCredential` checks). A missing
 * connection is checked against a target no grant names, so only org-wide
 * holders pass.
 */
export const authorizeIntegration = Effect.fn(
	'integrations.authorize-integration.authorizeIntegration',
)(function* (
	ctx: CapabilityContext,
	permission: IntegrationPermission,
	name: string,
) {
	const request = requireMcpRequest(ctx.callerContext)
	const credentialId = yield* legacy('findIntegrationCredentialId', () =>
		findIntegrationCredentialId({
			env: ctx.env,
			userId: ownerIdFromCaller(ctx.callerContext),
			name,
		}),
	)
	yield* legacy('authorize', () =>
		authorize(
			{ env: ctx.env, request },
			permission,
			credentialId
				? credentialResource(request.org.id, { id: credentialId, name })
				: missingCredentialResource(request.org.id, name),
		),
	)
})

/**
 * Connecting under `name` creates the connection when none exists yet
 * (`integration:create`) and replaces it otherwise (`integration:write`).
 */
export const authorizeIntegrationConnect = Effect.fn(
	'integrations.authorize-integration.authorizeIntegrationConnect',
)(function* (ctx: CapabilityContext, name: string) {
	const credentialId = yield* legacy('findIntegrationCredentialId', () =>
		findIntegrationCredentialId({
			env: ctx.env,
			userId: ownerIdFromCaller(ctx.callerContext),
			name,
		}),
	)
	if (credentialId) {
		yield* authorizeIntegration(ctx, 'integration:write', name)
		return undefined
	}
	yield* legacy('authorize', () =>
		authorize(
			{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
			'integration:create',
		),
	)
})

/** An MCP server's row id is its credential id. */
export const authorizeMcpServer = Effect.fn(
	'integrations.authorize-integration.authorizeMcpServer',
)(function* (
	ctx: CapabilityContext,
	permission: IntegrationPermission,
	server: { id: string; name: string },
) {
	const request = requireMcpRequest(ctx.callerContext)
	yield* legacy('authorize', () =>
		authorize(
			{ env: ctx.env, request },
			permission,
			credentialResource(request.org.id, server),
		),
	)
})

export const loadIntegrationListScope = Effect.fn(
	'integrations.authorize-integration.loadIntegrationListScope',
)(function* (ctx: CapabilityContext, permission: IntegrationPermission) {
	return yield* legacy('loadResourceListScope', () =>
		loadResourceListScope(
			{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
			permission,
			'credential',
		),
	)
})

/** OAuth app registrations are org-wide configuration, not one connection. */
export const authorizeIntegrationOrgWide = Effect.fn(
	'integrations.authorize-integration.authorizeIntegrationOrgWide',
)(function* (ctx: CapabilityContext, permission: IntegrationPermission) {
	yield* legacy('authorizeOrgWide', () =>
		authorizeOrgWide(
			{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
			permission,
		),
	)
})
