import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	authorizePackageRead,
	authorizePackageWrite,
	authorizeTargetlessPermission,
} from '#worker/authorization/authorize.ts'
import { getEntitySourceByIdForUser } from '#worker/repo/entity-sources.ts'
import { getRepoSessionById } from '#worker/repo/repo-sessions.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'

type RepoSessionAuthorizationInput = {
	env: Env
	request: RequestContext | null
	/** The org that owns the session: the org the connection is bound to. */
	userId: OwnerId
	sessionId: string
}

async function loadRepoSessionSource(
	input: RepoSessionAuthorizationInput & { allowMissingSession?: boolean },
): Promise<EntitySourceRow | null> {
	const session = await getRepoSessionById(input.env, {
		userId: input.userId,
		sessionId: input.sessionId,
	})
	if (
		!session ||
		(input.allowMissingSession &&
			session.expires_at !== null &&
			Date.parse(session.expires_at) <= Date.now())
	) {
		if (input.allowMissingSession) return null
		throw new McpCallerError('Repo session was not found.')
	}
	const source = await getEntitySourceByIdForUser(input.env.APP_DB, {
		id: session.source_id,
		userId: input.userId,
	})
	if (!source) {
		if (input.allowMissingSession) return null
		throw new McpCallerError('Repo source was not found for this user.')
	}
	return source
}

/**
 * Authorize writes on the source behind a repo session.
 */
export async function authorizeRepoSessionPackageWrite(
	input: RepoSessionAuthorizationInput & {
		/**
		 * `repoDiscardSession` is idempotent. A missing catalog row is a
		 * successful no-op (`deleted: false`), so the write check only runs
		 * when the session still exists.
		 */
		allowMissingSession?: boolean
	},
): Promise<boolean> {
	const source = await loadRepoSessionSource(input)
	if (!source) return false
	if (source.entity_kind !== 'package') {
		await authorizeTargetlessPermission(input, 'package:write')
		return true
	}
	await authorizePackageWrite(
		{ env: input.env, request: input.request },
		{ id: source.entity_id, userId: source.user_id },
	)
	return true
}

/**
 * Authorize reads on the source behind a repo session.
 */
export async function authorizeRepoSessionPackageRead(
	input: RepoSessionAuthorizationInput,
): Promise<EntitySourceRow | null> {
	const source = await loadRepoSessionSource(input)
	if (source?.entity_kind !== 'package') {
		await authorizeTargetlessPermission(input, 'package:read')
		return null
	}
	await authorizePackageRead(
		{ env: input.env, request: input.request },
		{ id: source.entity_id, userId: source.user_id },
	)
	return source
}
