import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	authorize,
	authorizePackageWrite,
	packageResource,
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

const loadRepoSessionSource = Effect.fn(
	'authorize-repo-session-package.loadRepoSessionSource',
)(function* (
	input: RepoSessionAuthorizationInput & { allowMissingSession?: boolean },
): Effect.fn.Return<EntitySourceRow | null, unknown> {
	const session = yield* legacy('getRepoSessionById', () =>
		getRepoSessionById(input.env, {
			userId: input.userId,
			sessionId: input.sessionId,
		}),
	)
	if (!session) {
		if (input.allowMissingSession) return null
		return yield* Effect.fail(new McpCallerError('Repo session was not found.'))
	}
	const source = yield* legacy('getEntitySourceByIdForUser', () =>
		getEntitySourceByIdForUser(input.env.APP_DB, {
			id: session.source_id,
			userId: input.userId,
		}),
	)
	if (!source) {
		return yield* Effect.fail(
			new McpCallerError('Repo source was not found for this user.'),
		)
	}
	return source
})

/**
 * package:write on the package behind a repo session. Plain repos and jobs
 * are not packages, so a profile does not narrow them.
 */
export const authorizeRepoSessionPackageWrite = Effect.fn(
	'authorize-repo-session-package.authorizeRepoSessionPackageWrite',
)(function* (
	input: RepoSessionAuthorizationInput & {
		/**
		 * `repoDiscardSession` is idempotent. A missing catalog row is a
		 * successful no-op (`deleted: false`), so the write check only runs
		 * when the session still exists.
		 */
		allowMissingSession?: boolean
	},
): Effect.fn.Return<void, unknown> {
	const source = yield* loadRepoSessionSource(input)
	if (source?.entity_kind !== 'package') return
	yield* legacy('authorizePackageWrite', () =>
		authorizePackageWrite(
			{ env: input.env, request: input.request },
			{ id: source.entity_id, userId: source.user_id },
		),
	)
})

/**
 * package:read on the package behind a repo session. Sessions belong to the
 * org, so a member reads one only when they may read its package.
 */
export const authorizeRepoSessionPackageRead = Effect.fn(
	'authorize-repo-session-package.authorizeRepoSessionPackageRead',
)(function* (
	input: RepoSessionAuthorizationInput,
): Effect.fn.Return<EntitySourceRow | null, unknown> {
	const source = yield* loadRepoSessionSource(input)
	if (source?.entity_kind !== 'package') return null
	yield* legacy('authorize', () =>
		authorize(
			{ env: input.env, request: input.request },
			'package:read',
			packageResource({ id: source.entity_id, userId: source.user_id }),
		),
	)
	return source
})
