import {
	fileCollaborationEnabled,
	fileEffectivePermissions,
} from './feature.ts'
import { fileTreePermission, loadFileAncestors } from './tree-access.ts'
import { fileStoreRpc } from './client.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { FileMetadata } from '#universal/files.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import type {
	CollaborationAccess,
	CollaborationActor,
} from '#universal/file-collaboration.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import type { OAuthGrantListHelpers } from '#worker/oauth-grants.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { labelInboundMcpClient } from '#universal/connected-mcp-agents.ts'
import {
	filePresenceClientForMcpKind,
	isFilePresenceClient,
} from '#universal/file-presence-client.ts'

async function collaborationClientKind(env: Env, request: RequestContext) {
	if (isFilePresenceClient(request.clientKind)) return request.clientKind
	const { id: clientId, kind } = request.credential
	if (kind === 'cli') return 'kody-cli'
	if (kind !== 'mcp-oauth' || !clientId) return undefined
	const client = await withDeadline(
		{ label: 'files.presence_oauth_client', timeoutMs: 1000 },
		async () =>
			(
				await resolveOAuthHelpers<Pick<OAuthGrantListHelpers, 'lookupClient'>>(
					env,
				)
			)?.lookupClient?.(clientId),
	).catch((error: unknown) => {
		reportHandledError('files.presence_oauth_client', error)
		return undefined
	})
	return filePresenceClientForMcpKind(
		labelInboundMcpClient({ ...client, clientId }).kind,
	)
}

/**
 * Share binding and flag lookups by person and org within one access pass.
 * Create a fresh cache for each pass.
 */
export type FileAccessLookups = {
	bindings: Map<string, ReturnType<typeof loadLiveOrgBindingForOrg>>
	enabled: Map<string, Promise<boolean>>
}

function memo<T>(
	lookups: Map<string, Promise<T>> | undefined,
	key: string,
	load: () => Promise<T>,
): Promise<T> {
	if (!lookups) return load()
	let value = lookups.get(key)
	if (!value) {
		value = load()
		lookups.set(key, value)
	}
	return value
}

/** Room callers supply server-derived contexts. Never accept one from client JSON. */
export async function fileCollaborationAccess(
	env: Env,
	request: RequestContext,
	fileId: string,
	lookups?: FileAccessLookups,
): Promise<{
	request: RequestContext
	access: CollaborationAccess
	actor: CollaborationActor
	enabled: boolean
	/** The file as this check read it; missing when it does not exist. */
	file: FileMetadata | undefined
}> {
	const { actor } = request
	if (!actor) throw new Error('Sign in to open this file.')
	const personOrg = JSON.stringify([actor.userId, request.org.id])
	const binding = await memo(lookups?.bindings, personOrg, () =>
		loadLiveOrgBindingForOrg(env.APP_DB, actor.userId, request.org.id),
	)
	if (!binding) throw new Error('File access was revoked.')
	const fresh = {
		...request,
		membership: binding.role ? { role: binding.role } : null,
	}
	// Evaluated once per person/org and reused for both effective permissions
	// and the collaboration gates below.
	let enabledOnce: Promise<boolean> | undefined
	const enabledLookup = () =>
		(enabledOnce ??= memo(lookups?.enabled, personOrg, () =>
			fileCollaborationEnabled(env, fresh),
		))
	// A failed flag read is thrown after both reads below, so it never hides a
	// permission or file error.
	const settledFlag = () => Promise.allSettled([enabledLookup()])
	const store = fileStoreRpc(env, request.org.id)
	const [effective, files, [flag]] = await Promise.all([
		fileEffectivePermissions(env, fresh, async () => {
			const [flag] = await settledFlag()
			return flag.status === 'fulfilled' && flag.value
		}),
		typeof store.ancestors === 'function'
			? withDeadline(
					{
						label: 'store.ancestors',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => store.ancestors(request.org.id, fileId),
				).then((chain) => new Map(chain.map((file) => [file.id, file])))
			: loadFileAncestors(
					(id) =>
						withDeadline(
							{
								label: 'store.metadata',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() => store.metadata(request.org.id, id),
						),
					fileId,
				),
		settledFlag(),
	])
	if (flag.status === 'rejected') throw flag.reason
	const enabled = flag.value
	const holds = (
		permission:
			| 'file:read'
			| 'file:write'
			| 'file:comment'
			| 'file:manage_access',
	) => fileTreePermission(effective, files, permission, fileId)
	const read =
			holds('file:read') && ![...files.values()].some((file) => file.trashedAt),
		write = read && enabled && holds('file:write')
	const profileId = request.credential.profileId ?? null
	const agent = request.credential.kind !== 'session'
	const clientKind =
		agent && read ? await collaborationClientKind(env, request) : undefined
	return {
		request: fresh,
		enabled,
		file: files.get(fileId),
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
			...(clientKind ? { clientKind } : {}),
			profileId,
			runId:
				request.credential.kind === 'execution-context-run'
					? request.credential.id
					: null,
		},
	}
}
