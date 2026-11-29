import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import {
	fileCollaborationEnabled,
	fileEffectivePermissions,
} from './feature.ts'
import { fileTreePermission, loadFileAncestors } from './tree-access.ts'
import { fileStoreRpc } from './client.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import type {
	CollaborationAccess,
	CollaborationActor,
} from '#universal/file-collaboration.ts'

/**
 * Share binding and flag lookups by person and org within one access pass.
 * Create a fresh cache for each pass.
 */
export type FileAccessLookups = {
	bindings: Map<
		string,
		Effect.Effect<Awaited<ReturnType<typeof loadLiveOrgBindingForOrg>>, unknown>
	>
	enabled: Map<string, Effect.Effect<boolean, unknown>>
}

function memo<T>(
	lookups: Map<string, Effect.Effect<T, unknown>> | undefined,
	key: string,
	load: Effect.Effect<T, unknown>,
) {
	return Effect.gen(function* () {
		if (!lookups) return yield* load
		let value = lookups.get(key)
		if (!value) {
			value = yield* Effect.cached(load)
			lookups.set(key, value)
		}
		return yield* value
	})
}

/** Room callers supply server-derived contexts. Never accept one from client JSON. */
export const fileCollaborationAccess = Effect.fn(
	'files.fileCollaborationAccess',
)(function* (
	env: Env,
	request: RequestContext,
	fileId: string,
	lookups?: FileAccessLookups,
): Effect.fn.Return<
	{
		request: RequestContext
		access: CollaborationAccess
		actor: CollaborationActor
	},
	unknown
> {
	const { actor } = request
	if (!actor) return yield* Effect.fail(new Error('Sign in to open this file.'))
	const personOrg = JSON.stringify([actor.userId, request.org.id])
	const binding = yield* memo(
		lookups?.bindings,
		personOrg,
		legacy('files.loadLiveOrgBindingForOrg', () =>
			loadLiveOrgBindingForOrg(env.APP_DB, actor.userId, request.org.id),
		),
	)
	if (!binding) return yield* Effect.fail(new Error('File access was revoked.'))
	const fresh = {
		...request,
		membership: binding.role ? { role: binding.role } : null,
	}
	// Evaluated once per person/org and reused for both effective permissions
	// and the collaboration gates below.
	const enabledOnce = yield* Effect.cached(
		memo(lookups?.enabled, personOrg, fileCollaborationEnabled(env, fresh)),
	)
	const effective = yield* fileEffectivePermissions(
		env,
		fresh,
		() => enabledOnce,
	)
	const store = fileStoreRpc(env, request.org.id)
	const files = yield* loadFileAncestors(
		(id) =>
			durableObject('files.collaboration.metadata', () =>
				store.metadata(request.org.id, id),
			).pipe(Effect.mapError(outboundCause)),
		fileId,
	)
	const holds = (
		permission:
			| 'file:read'
			| 'file:write'
			| 'file:comment'
			| 'file:manage_access',
	) => fileTreePermission(effective, files, permission, fileId)
	const read =
			holds('file:read') && ![...files.values()].some((file) => file.trashedAt),
		enabled = yield* enabledOnce,
		write = read && enabled && holds('file:write')
	const profileId = request.credential.profileId ?? null
	const agent = request.credential.kind !== 'session'
	return {
		request: fresh,
		access: {
			read,
			write,
			comment: read && enabled && (write || holds('file:comment')),
			manage: read && holds('file:manage_access'),
		},
		actor: {
			id: agent
				? `${actor.userId}:agent:${profileId ?? request.credential.kind}`
				: actor.userId,
			personId: actor.userId,
			name: agent
				? `${actor.username ?? 'Member'}’s agent`
				: (actor.username ?? 'Member'),
			kind: agent ? 'agent' : 'person',
			profileId,
			runId:
				request.credential.kind === 'execution-context-run'
					? request.credential.id
					: null,
		},
	}
})
