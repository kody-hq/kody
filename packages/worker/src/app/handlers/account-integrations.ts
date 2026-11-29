import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import { toOauthAppPublic } from '#mcp/capabilities/integrations/oauth-app-shared.ts'
import { encryptUserOauthAppClientSecret } from '#worker/integrations/credentials.ts'
import {
	deleteIntegration,
	deleteOauthAppWithConnections,
	getOauthApp,
	grantIntegrationPackage,
	listJoinedIntegrations,
	rotateOauthAppClientCredentials,
	setIntegrationUsage,
} from '#worker/integrations/service.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { requireWebsiteIntegrationPermission } from '#app/handlers/website-integration-access.ts'
import type { z } from 'zod'
import type {
	rotateOauthAppCredentialsSchema,
	setUsageSchema,
	approvePackageSchema,
} from '#universal/integration-mutations.ts'

export const setAccountIntegrationUsage = Effect.fn(
	'account-integrations.setAccountIntegrationUsage',
)(function* (
	input: {
		env: Env
		user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	} & z.infer<typeof setUsageSchema>,
) {
	yield* requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:write',
		action: 'change connection access',
		connectionName: input.name,
	})
	const allowedPackageIds =
		input.usageMode === 'packages' ? (input.allowedPackageIds ?? []) : []
	const updated = yield* legacy(
		'account-integrations.setAccountIntegrationUsage.setIntegrationUsage',
		() =>
			setIntegrationUsage({
				env: input.env,
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				name: input.name,
				usageMode: input.usageMode,
				allowedPackageIds,
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			}),
	)
	if (!updated) {
		return operationResult(
			{ ok: false as const, error: 'Connection not found.' as const },
			404,
		)
	}
	return operationResult({
		ok: true as const,
		usageMode: updated.usageMode,
		allowedPackageIds: updated.allowedPackageIds,
	})
})

export const approveAccountIntegrationPackage = Effect.fn(
	'account-integrations.approveAccountIntegrationPackage',
)(function* (
	input: {
		env: Env
		user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	} & z.infer<typeof approvePackageSchema>,
) {
	yield* requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:write',
		action: 'change connection access',
		connectionName: input.name,
	})
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const savedPackage = (yield* legacy(
		'account-integrations.approveAccountIntegrationPackage.listSavedPackagesByUserId',
		() =>
			listSavedPackagesByUserId(input.env.APP_DB, {
				userId,
			}),
	)).find((entry) => entry.id === input.packageId)
	if (!savedPackage) {
		return operationResult(
			{
				ok: false as const,
				error: 'That package is not on this account.' as const,
			},
			400,
		)
	}
	const updated = yield* legacy(
		'account-integrations.approveAccountIntegrationPackage.grantIntegrationPackage',
		() =>
			grantIntegrationPackage({
				env: input.env,
				userId,
				name: input.name,
				packageId: input.packageId,
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			}),
	)
	if (!updated) {
		return operationResult(
			{ ok: false as const, error: 'Connection not found.' as const },
			404,
		)
	}
	return operationResult({
		ok: true as const,
		alreadyGranted:
			updated.usageMode === 'any' ||
			updated.allowedPackageIds.includes(input.packageId),
		usageMode: updated.usageMode,
		allowedPackageIds: updated.allowedPackageIds,
	})
})

export const disconnectAccountIntegration = Effect.fn(
	'account-integrations.disconnectAccountIntegration',
)(function* (input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	name: string
}) {
	yield* requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:delete',
		action: 'disconnect connections',
		connectionName: input.name,
	})
	const deleted = yield* legacy(
		'account-integrations.disconnectAccountIntegration.deleteIntegration',
		() =>
			deleteIntegration({
				env: input.env,
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				name: input.name,
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			}),
	)
	if (!deleted) {
		return operationResult(
			{ ok: false as const, error: 'Connection not found.' as const },
			404,
		)
	}
	return operationResult({ ok: true as const, deleted: true })
})

export const deleteAccountOauthApp = Effect.fn(
	'account-integrations.deleteAccountOauthApp',
)(function* (input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	appSlug: string
}) {
	yield* requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:delete',
		action: 'delete OAuth apps',
	})
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const existing = yield* legacy(
		'account-integrations.deleteAccountOauthApp.getOauthApp',
		() =>
			getOauthApp({
				env: input.env,
				userId,
				slug: input.appSlug,
			}),
	)
	if (!existing) {
		return operationResult(
			{ ok: false as const, error: 'OAuth app not found.' as const },
			404,
		)
	}
	const result = yield* legacy(
		'account-integrations.deleteAccountOauthApp.deleteOauthAppWithConnections',
		() =>
			deleteOauthAppWithConnections({
				env: input.env,
				userId,
				slug: existing.slug,
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			}),
	)
	if (!result.deleted) {
		return operationResult(
			{ ok: false as const, error: 'OAuth app not found.' as const },
			404,
		)
	}
	return operationResult({
		ok: true as const,
		deleted: true,
		connectionNames: result.connectionNames,
	})
})

export const rotateAccountOauthAppCredentials = Effect.fn(
	'account-integrations.rotateAccountOauthAppCredentials',
)(function* (
	input: {
		env: Env
		user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	} & z.infer<typeof rotateOauthAppCredentialsSchema>,
) {
	yield* requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:write',
		action: 'rotate OAuth app credentials',
	})
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const existing = yield* legacy(
		'account-integrations.rotateAccountOauthAppCredentials.getOauthApp',
		() =>
			getOauthApp({
				env: input.env,
				userId,
				slug: input.appSlug,
			}),
	)
	if (!existing) {
		return operationResult(
			{ ok: false as const, error: 'OAuth app not found.' as const },
			404,
		)
	}

	const nextClientId = input.clientId?.trim() || existing.clientId

	return yield* Effect.gen(function* () {
		// One write: a new client id drops the old secret unless a new one comes with it.
		const rotated = yield* Effect.gen(function* () {
			const argument1 = yield* legacy(
				'account-integrations.rotateAccountOauthAppCredentials.encryptUserOauthAppClientSecret',
				() =>
					encryptUserOauthAppClientSecret({
						env: input.env,
						userId,
						slug: existing.slug,
						value: input.clientSecret!,
					}),
			)
			return yield* legacy(
				'account-integrations.rotateAccountOauthAppCredentials.rotateOauthAppClientCredentials',
				() =>
					rotateOauthAppClientCredentials({
						env: input.env,
						userId,
						slug: existing.slug,
						clientId: nextClientId,
						...(input.clientSecret
							? {
									clientSecretEncrypted: argument1,
								}
							: {}),
					}),
			)
		})
		const joined = yield* legacy(
			'account-integrations.rotateAccountOauthAppCredentials.listJoinedIntegrations',
			() =>
				listJoinedIntegrations({
					env: input.env,
					userId,
				}),
		)
		const connections = joined
			.filter((entry) => entry.app.slug === rotated.slug)
			.map(({ connection }) => ({
				name: connection.name,
				accountLabel: connection.accountLabel,
			}))
		return operationResult({
			ok: true as const,
			app: toOauthAppPublic(
				{ ...rotated, connectionCount: connections.length },
				connections,
			),
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				return operationResult(
					{
						ok: false as const,
						error:
							error instanceof Error
								? error.message
								: 'Unable to rotate OAuth app credentials.',
					},
					400,
				)
			}),
		),
	)
})
