import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { getEntitySourceByEntity } from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import {
	getUserRepoById,
	getUserRepoByName,
	type UserRepoRecord,
} from '#worker/repo/user-repos.ts'

export type UserRepoIdentity = {
	repo_id?: string
	name?: string
}

/**
 * Resolve a plain repo the caller owns.
 *
 * - `name` looks up by normalized repo name.
 * - `repo_id` tries UUID id first, then falls back to name. OpenAPI path
 *   `/v1/repos/{repo_id}/…` therefore accepts a UUID or a repo name (same
 *   pattern as MCP server `{server}` id-or-name). Prefer the body-only
 *   `/v1/repos/git-remote` alias when calling with `name` from OpenAPI/CLI.
 */
export const resolveOwnedUserRepo = Effect.fn(
	'resolve-user-repo.resolveOwnedUserRepo',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	args: UserRepoIdentity
}): Effect.fn.Return<
	{ userRepo: UserRepoRecord; source: EntitySourceRow },
	unknown
> {
	if ((input.args.repo_id === undefined) === (input.args.name === undefined)) {
		return yield* Effect.fail(
			new McpCallerError('Provide exactly one of `repo_id` or `name`.'),
		)
	}
	const userRepo =
		input.args.repo_id !== undefined
			? yield* resolveUserRepoByIdOrName({
					db: input.db,
					userId: input.userId,
					repoIdOrName: input.args.repo_id,
				})
			: yield* legacy('getUserRepoByName', () =>
					getUserRepoByName(input.db, {
						userId: input.userId,
						name: input.args.name ?? '',
					}),
				)
	if (!userRepo) {
		const missingId = input.args.repo_id ?? input.args.name
		return yield* Effect.fail(
			new McpCallerError(`Plain repo "${missingId}" was not found.`),
		)
	}
	const source = yield* legacy('getEntitySourceByEntity', () =>
		getEntitySourceByEntity(input.db, {
			userId: input.userId,
			entityKind: 'repo',
			entityId: userRepo.id,
		}),
	)
	if (!source) {
		return yield* Effect.fail(
			new McpCallerError('Repo source was not found for this user.'),
		)
	}
	return { userRepo, source }
})

const resolveUserRepoByIdOrName = Effect.fn(
	'resolve-user-repo.resolveUserRepoByIdOrName',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	repoIdOrName: string
}): Effect.fn.Return<UserRepoRecord | null, unknown> {
	const byId = yield* legacy('getUserRepoById', () =>
		getUserRepoById(input.db, {
			userId: input.userId,
			repoId: input.repoIdOrName,
		}),
	)
	if (byId) return byId
	return yield* legacy('getUserRepoByName', () =>
		getUserRepoByName(input.db, {
			userId: input.userId,
			name: input.repoIdOrName,
		}),
	)
})
