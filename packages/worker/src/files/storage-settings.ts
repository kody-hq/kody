import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import {
	fileEffectivePermissions,
	fileCollaborationEnabled,
} from './feature.ts'
import {
	checkOwnerOnly,
	checkPermission,
} from '#worker/authorization/authorize.ts'
import {
	optionalOrgAuditWriter,
	recordCommittedOrgAuditEvent,
} from '#worker/orgs/org-audit.ts'
import { listSecrets } from '#worker/secrets/service.ts'
import { fileStoreRpc } from './client.ts'
import type { FileStorageConfig } from '#universal/file-storage.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { storageEndpoint } from './object-storage.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
async function ownerContext(ctx: CapabilityContext) {
	const request = requireMcpRequest(ctx.callerContext)
	if (!request.actor) throw new McpCallerError('Sign in to manage storage.')
	const binding = await loadLiveOrgBindingForOrg(
		ctx.env.APP_DB,
		request.actor.userId,
		request.org.id,
	)
	const fresh = {
		...request,
		membership: binding?.role ? { role: binding.role } : null,
	}
	const access = await fileEffectivePermissions(ctx.env, fresh)
	const filesAvailable =
		checkOwnerOnly(access, 'file:manage_access') &&
		(await fileCollaborationEnabled(ctx.env, fresh))
	return {
		filesAvailable,
		request: fresh,
		access,
		store: fileStoreRpc(ctx.env, request.org.id),
	}
}
async function scope(ctx: CapabilityContext) {
	const owner = await ownerContext(ctx)
	if (!owner.filesAvailable)
		throw new McpCallerError('Only a workspace owner can manage file storage.')
	return owner
}

// A workspace can stop paying for extra space even when Files is turned off.
export async function fileStorageBillingOwner(ctx: CapabilityContext) {
	const owner = await ownerContext(ctx)
	if (
		owner.request.credential.kind !== 'session' ||
		!checkOwnerOnly(owner.access, 'billing:write')
	)
		throw new McpCallerError(
			'Sign in as a workspace owner to change your storage plan.',
		)
	return owner
}

async function storageCredentials(
	env: Env,
	s: Awaited<ReturnType<typeof scope>>,
) {
	return (
		await listSecrets({
			env,
			userId: s.request.org.id,
			scope: 'user',
		})
	).filter(
		(secret) =>
			secret.credentialId &&
			!secret.disconnected &&
			(!secret.expiresAt || Date.parse(secret.expiresAt) > Date.now()) &&
			!secret.allowedPackages.length &&
			checkPermission(s.access, 'secret:use', {
				type: 'credential',
				id: secret.credentialId,
				orgId: s.request.org.id,
				label: secret.name,
			}).allowed,
	)
}

export async function listFileStorageCredentialNames(ctx: CapabilityContext) {
	const names = (await storageCredentials(ctx.env, await scope(ctx))).map(
		(secret) => secret.name,
	)
	return names.sort((a, b) => a.localeCompare(b))
}

export async function getFileStorage(ctx: CapabilityContext) {
	const s = await scope(ctx)
	return s.store.storageStatus(s.request.org.id)
}
export async function setFileRetention(
	ctx: CapabilityContext,
	enabled: boolean,
) {
	const s = await scope(ctx)
	if (
		s.request.credential.kind !== 'session' ||
		!checkOwnerOnly(s.access, 'file:delete')
	)
		throw new McpCallerError('Sign in as an owner to manage automatic cleanup.')
	const orgId = s.request.org.id
	return withAccountWriteLease({
		db: ctx.env.APP_DB,
		env: ctx.env,
		ownerId: orgId,
		holder: 'file-retention',
		write: async () => {
			const status = await s.store.setAutomaticCleanup(orgId, enabled)
			await recordCommittedOrgAuditEvent(
				optionalOrgAuditWriter(ctx.env, s.request),
				{
					orgId,
					action: 'file.retention.change',
					resourceType: 'org',
					details: { enabled },
				},
			)
			return status
		},
	})
}

export async function getFileStorageMigrationStatus(ctx: CapabilityContext) {
	const s = await scope(ctx)
	return s.store.storageMigrationStatus(s.request.org.id)
}
export async function startFileStorageMigration(ctx: CapabilityContext) {
	const s = await scope(ctx)
	return withAccountWriteLease({
		db: ctx.env.APP_DB,
		env: ctx.env,
		ownerId: s.request.org.id,
		holder: 'file-storage-migration',
		write: () => s.store.startStorageMigration(s.request.org.id),
	})
}
export async function configureFileStorage(
	ctx: CapabilityContext,
	configuration: FileStorageConfig | null,
) {
	const s = await scope(ctx)
	let config: FileStorageConfig | null = null
	if (configuration) {
		storageEndpoint(configuration.endpoint)
		const found = (await storageCredentials(ctx.env, s)).find(
			(secret) => secret.name === configuration.credentialName,
		)
		if (!found?.credentialId)
			throw new McpCallerError(
				'Use a dedicated workspace credential that you can use, without a package restriction.',
			)
		config = {
			...configuration,
			credentialId: found.credentialId,
			authorizedBy: s.request.actor!.userId,
		}
	}
	return withAccountWriteLease({
		db: ctx.env.APP_DB,
		env: ctx.env,
		ownerId: s.request.org.id,
		holder: 'file-storage-settings',
		write: () => s.store.configureStorage(s.request.org.id, config),
	})
}
