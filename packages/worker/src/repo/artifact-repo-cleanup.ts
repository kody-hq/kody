import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import {
	getArtifactsBinding,
	hasArtifactsAccess,
	type ArtifactDeleteRepoResult,
} from './artifacts.ts'
import { deleteArtifactsRepoPushSubscription } from './artifacts-push-subscriptions.ts'
import {
	deleteArtifactsPushSubscriptionBySourceId,
	getArtifactsPushSubscriptionBySourceId,
} from './artifacts-push-subscription-store.ts'
import {
	getEntitySourceByIdForUser,
	listEntitySourcesByUser,
} from './entity-sources.ts'
import {
	listRepoSessionsBySource,
	listRepoSessionsByUser,
} from './repo-sessions.ts'
import type { EntitySourceRow } from './types.ts'

function logArtifactRepoDeleted(input: {
	userId: OwnerId
	repoName: string
	result: ArtifactDeleteRepoResult
}) {
	console.info(
		JSON.stringify({
			message: input.result.alreadyDeleted
				? 'artifact repo already absent during cleanup'
				: 'artifact repo deleted',
			userId: input.userId,
			repoName: input.repoName,
			repoId: input.result.id,
		}),
	)
}

export const deleteUserScopedArtifactRepo = Effect.fn(
	'repo.deleteUserScopedArtifactRepo',
)(function* (input: {
	env: Env
	userId: OwnerId
	repoName: string
	warnings?: Array<string>
	/**
	 * Cloudflare Artifacts REST delete can return before `get` observes
	 * `not_found`. Community fork fallback needs the dest gone before
	 * `ensureEntitySource` recreates an empty repo with bootstrapAccess.
	 */
	waitUntilAbsent?: boolean
	waitUntilAbsentAttempts?: number
	waitUntilAbsentDelayMs?: number
}) {
	const repoName = input.repoName.trim()
	if (!repoName) return false
	if (!hasArtifactsAccess(input.env)) {
		return false
	}
	return yield* Effect.gen(function* () {
		const binding = getArtifactsBinding(input.env)
		const result = yield* binding.delete(repoName)
		logArtifactRepoDeleted({
			userId: input.userId,
			repoName,
			result,
		})
		if (input.waitUntilAbsent) {
			const maxAttempts = input.waitUntilAbsentAttempts ?? 10
			const delayMs = input.waitUntilAbsentDelayMs ?? 50
			for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
				const observed = yield* binding.get(repoName)
				if (observed.status === 'not_found') break
				if (attempt === maxAttempts) {
					const message = `Artifact repo "${repoName}" still present after delete (${observed.status}).`
					input.warnings?.push(message)
					console.warn(
						JSON.stringify({
							message: 'artifact repo delete not yet absent',
							userId: input.userId,
							repoName,
							status: observed.status,
						}),
					)
					return false
				}
				yield* Effect.sleep(Duration.millis(delayMs))
			}
		}
		return true
	}).pipe(
		Effect.catch((error) => {
			const message = getErrorMessage(error)
			input.warnings?.push(
				`Artifact repo delete failed for ${repoName}: ${message}`,
			)
			console.warn(
				JSON.stringify({
					message: 'artifact repo delete failed',
					userId: input.userId,
					repoName,
					error: message,
				}),
			)
			return Effect.succeed(false)
		}),
	)
})

function collectUniqueRepoNames(
	repoNames: ReadonlyArray<string | null | undefined>,
) {
	const unique = new Set<string>()
	for (const repoName of repoNames) {
		const trimmed = repoName?.trim()
		if (trimmed) unique.add(trimmed)
	}
	return Array.from(unique)
}

const deletePushSubscriptionForSource = Effect.fn(
	'repo.deletePushSubscriptionForSource',
)(function* (input: {
	env: Env
	userId: OwnerId
	source: EntitySourceRow
	warnings?: Array<string>
}) {
	const stored = yield* getArtifactsPushSubscriptionBySourceId(
		input.env.APP_DB,
		input.source.id,
	)
	if (!stored?.subscription_id) return
	yield* deleteArtifactsRepoPushSubscription({
		env: input.env,
		subscriptionId: stored.subscription_id,
		repoName: input.source.repo_id,
	}).pipe(
		Effect.catch((error) => {
			const message = getErrorMessage(error)
			input.warnings?.push(
				`Artifacts push event subscription delete failed for ${input.source.repo_id}: ${message}`,
			)
			console.warn(
				JSON.stringify({
					message: 'artifacts push event subscription delete failed',
					userId: input.userId,
					repoName: input.source.repo_id,
					subscriptionId: stored.subscription_id,
					error: message,
				}),
			)
			return Effect.void
		}),
	)
	yield* deleteArtifactsPushSubscriptionBySourceId(input.env.APP_DB, {
		sourceId: input.source.id,
		userId: input.userId,
	}).pipe(
		Effect.catch((error) => {
			console.warn(
				JSON.stringify({
					message: 'failed to clear artifacts push subscription row',
					userId: input.userId,
					sourceId: input.source.id,
					error: getErrorMessage(error),
				}),
			)
			return Effect.void
		}),
	)
})

const deleteReposForEntitySource = Effect.fn('repo.deleteReposForEntitySource')(
	function* (input: {
		env: Env
		userId: OwnerId
		source: EntitySourceRow
		warnings?: Array<string>
	}) {
		if (input.source.user_id !== input.userId) {
			input.warnings?.push(
				`Skipped artifact repo cleanup for source ${input.source.id}: user scope mismatch.`,
			)
			return 0
		}
		yield* deletePushSubscriptionForSource({
			env: input.env,
			userId: input.userId,
			source: input.source,
			warnings: input.warnings,
		})
		const sessions = yield* legacy('repo.listRepoSessionsBySource', () =>
			listRepoSessionsBySource(input.env, {
				userId: input.userId,
				sourceId: input.source.id,
			}),
		)
		const repoNames = collectUniqueRepoNames([
			input.source.repo_id,
			...sessions.map((session) => session.source_repo_id),
		])
		let deleted = 0
		for (const repoName of repoNames) {
			if (
				yield* deleteUserScopedArtifactRepo({
					env: input.env,
					userId: input.userId,
					repoName,
					warnings: input.warnings,
				})
			) {
				deleted += 1
			}
		}
		return deleted
	},
)

export const cleanupArtifactReposForPackage = Effect.fn(
	'repo.cleanupArtifactReposForPackage',
)(function* (input: {
	env: Env
	userId: OwnerId
	sourceId: string
	warnings?: Array<string>
}) {
	const source = yield* getEntitySourceByIdForUser(input.env.APP_DB, {
		id: input.sourceId,
		userId: input.userId,
	})
	if (!source) return 0
	if (source.user_id !== input.userId) {
		input.warnings?.push(
			`Skipped artifact repo cleanup for package source ${input.sourceId}: user scope mismatch.`,
		)
		return 0
	}
	if (!hasArtifactsAccess(input.env)) {
		const sessions = yield* legacy('repo.listRepoSessionsBySource', () =>
			listRepoSessionsBySource(input.env, {
				userId: input.userId,
				sourceId: source.id,
			}),
		)
		const repoCount = collectUniqueRepoNames([
			source.repo_id,
			...sessions.map((session) => session.source_repo_id),
		]).length
		if (repoCount > 0) {
			input.warnings?.push(
				`Cloudflare Artifacts access was unavailable; ${repoCount} artifact repo(s) for the deleted package were not removed and must be cleaned up manually.`,
			)
		}
		return 0
	}
	return yield* deleteReposForEntitySource({
		env: input.env,
		userId: input.userId,
		source,
		warnings: input.warnings,
	})
})

export const cleanupArtifactReposForSource = Effect.fn(
	'repo.cleanupArtifactReposForSource',
)(function* (input: {
	env: Env
	userId: OwnerId
	sourceId: string
	warnings?: Array<string>
}) {
	const source = yield* getEntitySourceByIdForUser(input.env.APP_DB, {
		id: input.sourceId,
		userId: input.userId,
	})
	if (!source) return { deleted: 0, artifactAccessUnavailable: false }
	if (source.user_id !== input.userId) {
		input.warnings?.push(
			`Skipped artifact repo cleanup for source ${input.sourceId}: user scope mismatch.`,
		)
		return { deleted: 0, artifactAccessUnavailable: false }
	}
	if (!hasArtifactsAccess(input.env)) {
		const sessions = yield* legacy('repo.listRepoSessionsBySource', () =>
			listRepoSessionsBySource(input.env, {
				userId: input.userId,
				sourceId: source.id,
			}),
		)
		const repoCount = collectUniqueRepoNames([
			source.repo_id,
			...sessions.map((session) => session.source_repo_id),
		]).length
		if (repoCount > 0) {
			input.warnings?.push(
				`Cloudflare Artifacts access was unavailable; ${repoCount} artifact repo(s) for source ${source.id} were not removed and must be cleaned up manually.`,
			)
		}
		return { deleted: 0, artifactAccessUnavailable: true }
	}
	return {
		deleted: yield* deleteReposForEntitySource({
			env: input.env,
			userId: input.userId,
			source,
			warnings: input.warnings,
		}),
		artifactAccessUnavailable: false,
	}
})

export const cleanupAllUserArtifactRepos = Effect.fn(
	'repo.cleanupAllUserArtifactRepos',
)(function* (input: { env: Env; userId: OwnerId; warnings: Array<string> }) {
	if (!hasArtifactsAccess(input.env)) {
		if ((yield* countUserArtifactRepoReferences(input.env, input.userId)) > 0) {
			input.warnings.push(
				'Cloudflare Artifacts access was unavailable; artifact repos referenced by the deleted user were not removed and must be cleaned up manually.',
			)
		}
		return 0
	}

	const [sources, sessions] = yield* Effect.all(
		[
			listEntitySourcesByUser(input.env.APP_DB, input.userId),
			legacy('repo.listRepoSessionsByUser', () =>
				listRepoSessionsByUser(input.env, input.userId),
			),
		],
		{ concurrency: 'unbounded' },
	)
	for (const source of sources) {
		yield* deletePushSubscriptionForSource({
			env: input.env,
			userId: input.userId,
			source,
			warnings: input.warnings,
		})
	}
	const repoNames = collectUniqueRepoNames([
		...sources.map((source) => source.repo_id),
		...sessions.map((session) => session.source_repo_id),
	])
	let deleted = 0
	for (const repoName of repoNames) {
		if (
			yield* deleteUserScopedArtifactRepo({
				env: input.env,
				userId: input.userId,
				repoName,
				warnings: input.warnings,
			})
		) {
			deleted += 1
		}
	}
	return deleted
})

const countUserArtifactRepoReferences = Effect.fn(
	'repo.countUserArtifactRepoReferences',
)(function* (env: Env, userId: OwnerId) {
	const [sources, sessions] = yield* Effect.all(
		[
			listEntitySourcesByUser(env.APP_DB, userId),
			legacy('repo.listRepoSessionsByUser', () =>
				listRepoSessionsByUser(env, userId),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return collectUniqueRepoNames([
		...sources.map((source) => source.repo_id),
		...sessions.map((session) => session.source_repo_id),
	]).length
})
