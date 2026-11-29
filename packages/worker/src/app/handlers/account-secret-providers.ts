import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	bindSecretProvider,
	grantSecretProviderToPackage,
	revokeSecretProviderGrant,
	unbindSecretProvider,
} from '#mcp/secrets/secret-providers/service.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { authorizeOrgWide } from '#worker/authorization/authorize.ts'
import { createVaultItemCredential } from '#worker/credentials/vault-item-credential.ts'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

export const createAccountVaultItemCredential = Effect.fn(
	'account-secret-providers.createAccountVaultItemCredential',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	bindingId: string
	itemId: string
	field: string
	name: string
	hosts: Array<string>
	provider?: string
}) {
	yield* legacy(
		'account-secret-providers.createAccountVaultItemCredential.authorizeOrgWide',
		() =>
			authorizeOrgWide(
				{ env: input.env, request: input.user.request },
				'secret:write',
			),
	)
	yield* legacy(
		'account-secret-providers.createAccountVaultItemCredential.createVaultItemCredential',
		() =>
			createVaultItemCredential({
				...input,
				ownerId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			}),
	)
	return operationResult({ ok: true as const })
})

export const bindAccountSecretProvider = Effect.fn(
	'account-secret-providers.bindAccountSecretProvider',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	provider: string
	packageId: string
	doorCredentialId?: string
	doorSecretName?: string
	config: Record<string, string>
	requestUrl: string
}) {
	const bound = yield* legacy(
		'account-secret-providers.bindAccountSecretProvider.bindSecretProvider',
		() =>
			bindSecretProvider({
				env: input.env,
				baseUrl: new URL(input.requestUrl).origin,
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				providerId: input.provider.trim(),
				packageId: input.packageId.trim(),
				doorCredentialId: input.doorCredentialId,
				doorSecretName: input.doorSecretName,
				config: input.config,
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			}),
	)
	return operationResult({ ok: true as const, bound })
})

export const unbindAccountSecretProvider = Effect.fn(
	'account-secret-providers.unbindAccountSecretProvider',
)(function* (input: { env: Env; user: AuthenticatedUser; provider: string }) {
	yield* legacy(
		'account-secret-providers.unbindAccountSecretProvider.unbindSecretProvider',
		() =>
			unbindSecretProvider({
				env: input.env,
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				providerId: input.provider.trim(),
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			}),
	)
	return operationResult({ ok: true as const })
})

export const grantAccountSecretProvider = Effect.fn(
	'account-secret-providers.grantAccountSecretProvider',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	provider: string
	ref: string
	packageId: string
}) {
	const granted = yield* legacy(
		'account-secret-providers.grantAccountSecretProvider.grantSecretProviderToPackage',
		() =>
			grantSecretProviderToPackage({
				env: input.env,
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				providerId: input.provider.trim(),
				ref: input.ref.trim(),
				packageId: input.packageId.trim(),
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			}),
	)
	return operationResult({ ok: true as const, granted })
})

export const revokeAccountSecretProvider = Effect.fn(
	'account-secret-providers.revokeAccountSecretProvider',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	provider: string
	ref: string
	packageId: string
}) {
	yield* legacy(
		'account-secret-providers.revokeAccountSecretProvider.revokeSecretProviderGrant',
		() =>
			revokeSecretProviderGrant({
				env: input.env,
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				providerId: input.provider.trim(),
				ref: input.ref.trim(),
				packageId: input.packageId.trim(),
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			}),
	)
	return operationResult({ ok: true as const })
})
