import { reportHandledError } from '#worker/outbound/typed-failure.ts'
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
import { requireWebsiteIntegrationPermission } from '#app/handlers/website-integration-access.ts'
import { authorize } from '#worker/authorization/authorize.ts'
import { credentialResource } from '#worker/credentials/credential-ids.ts'
import { loadPinnedCredentialEditTarget } from '#worker/credentials/credential-edit-target.ts'
import type { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { parseTemporaryExpiresAt } from '#worker/credentials/temporary-grants.ts'
import type {
	rotateOauthAppCredentialsSchema,
	setUsageSchema,
	approvePackageSchema,
} from '#universal/integration-mutations.ts'

function readTemporaryChange(input: { expiresAt?: string | null }) {
	try {
		const expiresAt = parseTemporaryExpiresAt(input.expiresAt)
		return {
			error: null,
			change: expiresAt ? { expiresAt } : null,
		}
	} catch (error) {
		if (!(error instanceof McpCallerError)) throw error
		return {
			change: null,
			error: operationResult({ ok: false, error: error.message }, 400),
		}
	}
}

export async function setAccountIntegrationUsage(
	input: {
		env: Env
		user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	} & z.infer<typeof setUsageSchema>,
) {
	const { env, user } = input
	const pinned = input.pinnedCredentialId
		? await loadPinnedCredentialEditTarget({
				env,
				request: user.request,
				credentialId: input.pinnedCredentialId,
			})
		: null
	if (input.pinnedCredentialId && !pinned)
		return operationResult({ ok: false, error: 'Connection not found.' }, 404)
	if (pinned) {
		await authorize(
			{ env, request: user.request },
			'integration:write',
			credentialResource(pinned.pinnedOrgId, pinned.credential),
		)
	} else {
		await requireWebsiteIntegrationPermission({
			env,
			user,
			permission: 'integration:write',
			action: 'change connection access',
			connectionName: input.name,
		})
	}
	const allowedPackageIds =
		input.usageMode === 'packages' ? (input.allowedPackageIds ?? []) : []
	const temporary = readTemporaryChange(input)
	if (temporary.error) return temporary.error
	const updated = await setIntegrationUsage({
		temporary: temporary.change,
		env: input.env,
		userId: pinned?.orgId ?? input.user.request.org.id,
		name: pinned?.credential.name ?? input.name,
		pinned: pinned
			? { id: pinned.credential.id, appOwnerId: pinned.pinnedOrgId }
			: undefined,
		usageMode: input.usageMode,
		allowedPackageIds,
		audit: orgAuditWriterFromRequest(input.env, input.user.request),
	})
	if (!updated) {
		return operationResult({ ok: false, error: 'Connection not found.' }, 404)
	}
	return operationResult({
		ok: true,
		usageMode: updated.usageMode,
		allowedPackageIds: updated.allowedPackageIds,
	})
}

export async function approveAccountIntegrationPackage(
	input: {
		env: Env
		user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	} & z.infer<typeof approvePackageSchema>,
) {
	await requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:write',
		action: 'change connection access',
		connectionName: input.name,
	})
	const userId = input.user.request.org.id
	const savedPackage = (
		await listSavedPackagesByUserId(input.env.APP_DB, {
			userId,
		})
	).find((entry) => entry.id === input.packageId)
	if (!savedPackage) {
		return operationResult(
			{ ok: false, error: 'That package is not on this account.' },
			400,
		)
	}
	const temporary = readTemporaryChange(input)
	if (temporary.error) return temporary.error
	const updated = await grantIntegrationPackage({
		temporary: temporary.change,
		env: input.env,
		userId,
		name: input.name,
		packageId: input.packageId,
		audit: orgAuditWriterFromRequest(input.env, input.user.request),
	})
	if (!updated) {
		return operationResult({ ok: false, error: 'Connection not found.' }, 404)
	}
	return operationResult({
		ok: true,
		alreadyGranted:
			updated.usageMode === 'any' ||
			updated.allowedPackageIds.includes(input.packageId),
		usageMode: updated.usageMode,
		allowedPackageIds: updated.allowedPackageIds,
	})
}

export async function disconnectAccountIntegration(input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	name: string
}) {
	await requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:delete',
		action: 'disconnect connections',
		connectionName: input.name,
	})
	const deleted = await deleteIntegration({
		env: input.env,
		userId: input.user.request.org.id,
		name: input.name,
		audit: orgAuditWriterFromRequest(input.env, input.user.request),
	})
	if (!deleted) {
		return operationResult({ ok: false, error: 'Connection not found.' }, 404)
	}
	return operationResult({ ok: true, deleted: true })
}

export async function deleteAccountOauthApp(input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	appSlug: string
}) {
	await requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:delete',
		action: 'delete OAuth apps',
	})
	const userId = input.user.request.org.id
	const existing = await getOauthApp({
		env: input.env,
		userId,
		slug: input.appSlug,
	})
	if (!existing) {
		return operationResult({ ok: false, error: 'OAuth app not found.' }, 404)
	}
	const result = await deleteOauthAppWithConnections({
		env: input.env,
		userId,
		slug: existing.slug,
		audit: orgAuditWriterFromRequest(input.env, input.user.request),
	})
	if (!result.deleted) {
		return operationResult({ ok: false, error: 'OAuth app not found.' }, 404)
	}
	return operationResult({
		ok: true,
		deleted: true,
		connectionNames: result.connectionNames,
	})
}

export async function rotateAccountOauthAppCredentials(
	input: {
		env: Env
		user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	} & z.infer<typeof rotateOauthAppCredentialsSchema>,
) {
	await requireWebsiteIntegrationPermission({
		env: input.env,
		user: input.user,
		permission: 'integration:write',
		action: 'rotate OAuth app credentials',
	})
	const userId = input.user.request.org.id
	const existing = await getOauthApp({
		env: input.env,
		userId,
		slug: input.appSlug,
	})
	if (!existing) {
		return operationResult({ ok: false, error: 'OAuth app not found.' }, 404)
	}

	const nextClientId = input.clientId?.trim() || existing.clientId

	try {
		// One write: a new client id drops the old secret unless a new one comes with it.
		const rotated = await rotateOauthAppClientCredentials({
			env: input.env,
			userId,
			slug: existing.slug,
			clientId: nextClientId,
			...(input.clientSecret
				? {
						clientSecretEncrypted: await encryptUserOauthAppClientSecret({
							env: input.env,
							userId,
							slug: existing.slug,
							value: input.clientSecret,
						}),
					}
				: {}),
		})
		const joined = await listJoinedIntegrations({
			env: input.env,
			userId,
		})
		const connections = joined
			.filter((entry) => entry.app.slug === rotated.slug)
			.map(({ connection }) => ({
				name: connection.name,
				accountLabel: connection.accountLabel,
			}))
		return operationResult({
			ok: true,
			app: toOauthAppPublic(
				{ ...rotated, connectionCount: connections.length },
				connections,
			),
		})
	} catch (error) {
		reportHandledError('rotate-account-oauth-app-credentials', error)
		return operationResult(
			{
				ok: false,
				error:
					error instanceof Error
						? error.message
						: 'Unable to rotate OAuth app credentials.',
			},
			400,
		)
	}
}
