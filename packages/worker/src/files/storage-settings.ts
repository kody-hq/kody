// effect-edge: account write lease callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import {
	fileEffectivePermissions,
	fileCollaborationEnabled,
} from './feature.ts'
import { checkPermission } from '#worker/authorization/authorize.ts'
import { listSecrets } from '#mcp/secrets/service.ts'
import { fileStoreRpc } from './client.ts'
import type { FileStorageConfig } from '#universal/file-storage.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { storageEndpoint } from './object-storage.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
const scope = Effect.fn('files.storageSettings.scope')(function* (
	ctx: CapabilityContext,
) {
	const request = requireMcpRequest(ctx.callerContext)
	const { actor } = request
	if (!actor)
		return yield* Effect.fail(new McpCallerError('Sign in to manage storage.'))
	const binding = yield* legacy(
		'files.storageSettings.loadLiveOrgBindingForOrg',
		() =>
			loadLiveOrgBindingForOrg(ctx.env.APP_DB, actor.userId, request.org.id),
	)
	const fresh = {
		...request,
		membership: binding?.role ? { role: binding.role } : null,
	}
	const access = yield* fileEffectivePermissions(ctx.env, fresh)
	if (
		binding?.role !== 'owner' ||
		!checkPermission(access, 'file:manage_access').allowed ||
		!(yield* fileCollaborationEnabled(ctx.env, fresh))
	)
		return yield* Effect.fail(
			new McpCallerError('Only a workspace owner can manage file storage.'),
		)
	return {
		request: fresh,
		access,
		store: fileStoreRpc(ctx.env, request.org.id),
	}
})
const storageCredentials = Effect.fn('files.storageCredentials')(function* (
	env: Env,
	s: Effect.Success<ReturnType<typeof scope>>,
) {
	const secrets = yield* legacy('files.storageCredentials.listSecrets', () =>
		listSecrets({
			env,
			userId: s.request.org.id,
			scope: 'user',
		}),
	)
	const now = yield* Clock.currentTimeMillis
	return secrets.filter(
		(secret) =>
			secret.credentialId &&
			!secret.disconnected &&
			(!secret.expiresAt || Date.parse(secret.expiresAt) > now) &&
			!secret.allowedPackages.length &&
			checkPermission(s.access, 'secret:use', {
				type: 'credential',
				id: secret.credentialId,
				orgId: s.request.org.id,
				label: secret.name,
			}).allowed,
	)
})

export const listFileStorageCredentialNames = Effect.fn(
	'files.listFileStorageCredentialNames',
)(function* (ctx: CapabilityContext) {
	const names = (yield* storageCredentials(ctx.env, yield* scope(ctx))).map(
		(secret) => secret.name,
	)
	return names.sort((a, b) => a.localeCompare(b))
})

export const getFileStorage = Effect.fn('files.getFileStorage')(function* (
	ctx: CapabilityContext,
) {
	const s = yield* scope(ctx)
	return yield* durableObject('files.getFileStorage.storageStatus', () =>
		s.store.storageStatus(s.request.org.id),
	).pipe(Effect.mapError(outboundCause))
})
export const configureFileStorage = Effect.fn('files.configureFileStorage')(
	function* (ctx: CapabilityContext, configuration: FileStorageConfig | null) {
		const s = yield* scope(ctx)
		let config: FileStorageConfig | null = null
		if (configuration) {
			storageEndpoint(configuration.endpoint)
			const found = (yield* storageCredentials(ctx.env, s)).find(
				(secret) => secret.name === configuration.credentialName,
			)
			if (!found?.credentialId)
				return yield* Effect.fail(
					new McpCallerError(
						'Use a dedicated workspace credential that you can use, without a package restriction.',
					),
				)
			config = {
				...configuration,
				credentialId: found.credentialId,
				authorizedBy: s.request.actor!.userId,
			}
		}
		return yield* legacy(
			'files.configureFileStorage.withAccountWriteLease',
			() =>
				withAccountWriteLease({
					db: ctx.env.APP_DB,
					env: ctx.env,
					stableUserId: s.request.org.id,
					holder: 'file-storage-settings',
					write: () =>
						runEdge(
							durableObject('files.configureFileStorage.configureStorage', () =>
								s.store.configureStorage(s.request.org.id, config),
							).pipe(Effect.mapError(outboundCause)),
						),
				}),
		)
	},
)
