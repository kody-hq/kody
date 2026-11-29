import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import {
	authorize,
	authorizeOrgWide,
	loadResourceListScope,
} from '#worker/authorization/authorize.ts'
import {
	credentialResource,
	missingCredentialResource,
} from '#worker/credentials/credential-ids.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { findSecret } from '#mcp/secrets/service.ts'
import type { SecretScope } from '#mcp/secrets/types.ts'
import type { StorageContext } from '#mcp/storage.ts'

type SecretPermission = Extract<OrgPermission, `secret:${string}`>

/**
 * What the secret checks read from a capability context. The website passes
 * its signed-in session here so its approvals run the same checks.
 */
export type SecretAuthorizationContext = {
	env: CapabilityContext['env']
	callerContext: Pick<CapabilityContext['callerContext'], 'request' | 'user'>
}

/**
 * Secrets are checked as the `credential` resource of the entry `name`
 * resolves to (the key `resolveCredential` checks). A missing secret is
 * checked against a target no grant names, so only org-wide holders pass.
 */
export const authorizeSecret = Effect.fn('authorize-secret.authorizeSecret')(
	function* (
		ctx: SecretAuthorizationContext,
		permission: SecretPermission,
		input: {
			name: string
			scope?: SecretScope | null
			storageContext?: StorageContext | null
		},
	) {
		const request = yield* Effect.try({
			try: () => requireMcpRequest(ctx.callerContext),
			catch: (error) => error,
		})
		const name = input.name.trim()
		const found = yield* legacy('findSecret', () =>
			findSecret({
				env: ctx.env,
				userId: ownerIdFromCaller(ctx.callerContext),
				name,
				scope: input.scope ?? undefined,
				storageContext: input.storageContext ?? null,
				includeExpired: true,
			}),
		)
		yield* legacy('authorize', () =>
			authorize(
				{ env: ctx.env, request },
				permission,
				found.credentialId
					? credentialResource(request.org.id, { id: found.credentialId, name })
					: missingCredentialResource(request.org.id, name),
			),
		)
	},
)

/** Updating a secret needs Write on it; creating one needs org-level Create. */
export const authorizeSecretSet = Effect.fn(
	'authorize-secret.authorizeSecretSet',
)(function* (
	ctx: SecretAuthorizationContext,
	input: {
		name: string
		scope: SecretScope
		storageContext: StorageContext | null
	},
) {
	const name = input.name.trim()
	const existing = yield* legacy('findSecret', () =>
		findSecret({
			env: ctx.env,
			userId: ownerIdFromCaller(ctx.callerContext),
			name,
			scope: input.scope,
			storageContext: input.storageContext,
			includeExpired: true,
		}),
	)
	const credentialId = existing.credentialId
	if (credentialId) {
		yield* legacy('authorize', () =>
			authorize(
				{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
				'secret:write',
				credentialResource(requireMcpRequest(ctx.callerContext).org.id, {
					id: credentialId,
					name,
				}),
			),
		)
		return
	}
	yield* legacy('authorize', () =>
		authorize(
			{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
			'secret:create',
		),
	)
})

export const loadSecretListScope = Effect.fn(
	'authorize-secret.loadSecretListScope',
)(function* (ctx: CapabilityContext, permission: SecretPermission) {
	return yield* legacy('loadResourceListScope', () =>
		loadResourceListScope(
			{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
			permission,
			'credential',
		),
	)
})

/** Vault provider bindings are org-wide configuration, not one secret. */
export const authorizeSecretOrgWide = Effect.fn(
	'authorize-secret.authorizeSecretOrgWide',
)(function* (ctx: CapabilityContext, permission: SecretPermission) {
	yield* legacy('authorizeOrgWide', () =>
		authorizeOrgWide(
			{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
			permission,
		),
	)
})
