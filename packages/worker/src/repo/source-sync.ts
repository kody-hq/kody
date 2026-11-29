import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	kv,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	hasArtifactsAccess,
	type ArtifactBootstrapAccess,
	isSnapshotOnlyArtifactsRemote,
	resolveExistingArtifactSourceRepo,
} from './artifacts.ts'
import {
	hasArtifactSourceSnapshotApi,
	writeArtifactSourceSnapshot,
} from './artifact-source-snapshot.ts'
import { createSnapshotFilesWorkspace, runRepoChecks } from './checks.ts'
import { sourceSyncSessionIdPrefix } from './repo-session-due.ts'
import { createRepoChecksError } from './repo-checks-failed-error.ts'
import { getEntitySourceById, updateEntitySource } from './entity-sources.ts'
import {
	buildRepoLargeFileMessage,
	findOversizedRepoSourceFile,
} from './large-file-policy.ts'
import { PackageCredentialNeedsApprovalError } from '#worker/credentials/credential-needs-approval.ts'
import { storePublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'
import { storePublishedCredentialStamp } from '#worker/credentials/credential-stamp-store.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	loadLockedSavedPackage,
	PackagePublishLockedError,
} from '#worker/package-registry/package-publish-lock.ts'
import { recordPackageAppPublish } from '#worker/package-runtime/package-app-authority.ts'
import { repoSessionRpc } from './repo-session-rpc.ts'
import {
	buildPublishedSourceSnapshotKvKey,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import type { EntitySourceRow } from './types.ts'
import {
	recordServerTimingPhase,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'

const withSourceTiming = <A, E>(
	timings: Array<ServerTimingEntry> | undefined,
	name: string,
	work: Effect.Effect<A, E>,
) =>
	Effect.gen(function* () {
		if (!timings) return yield* work
		const startedAt = yield* Clock.currentTimeMillis
		return yield* work.pipe(
			Effect.ensuring(
				Effect.gen(function* () {
					const endedAt = yield* Clock.currentTimeMillis
					recordServerTimingPhase(timings, { name, startedAt, endedAt })
				}),
			),
		)
	})

type SyncArtifactSourceInput = {
	env: Env
	userId: OwnerId
	baseUrl: string
	sourceId: string | null
	files: Record<string, string>
	/**
	 * Publishing an existing source writes only these paths from `files`
	 * instead of every file. `files` stays the full tree. Write edits encode
	 * content as UTF-8, so callers holding a loaded snapshot (where binary
	 * files are byte-for-byte strings) must not write files they did not
	 * change.
	 */
	editPaths?: ReadonlyArray<string>
	bootstrapAccess?: ArtifactBootstrapAccess | null
	/**
	 * First-publish a storage-layer fork from dest HEAD. Applies `files` on
	 * top of that commit through `bootstrapSource` instead of force-publishing
	 * an already-stamped source (which hits the overwrite confirmation gate).
	 */
	existingHeadCommit?: string
	destructiveOverwriteConfirmed?: boolean
	privateVisibilityChangeConfirmed?: boolean
	/**
	 * When set, package publish validates `package.json#name` against this
	 * scope instead of skipping scope checks. Used for username-rename
	 * rewrites that publish the new scope before `users.username` flips.
	 */
	expectedPackageScope?: string
	/** Optional git commit message used when publishing an existing source. */
	commitMessage?: string
	/** Request-scoped phase timings; omitted when the caller does not collect. */
	serverTiming?: Array<ServerTimingEntry>
	/** Website or platform-owned rewrites may promote a locked package. */
	allowLockedPublish?: boolean
	/** Platform-owned rewrites skip the credential needs approval pause. */
	credentialNeedsApproved?: boolean
	requestedByUserId?: string | null
	/**
	 * When false, commit and push HEAD without advancing published_commit.
	 * Used by fleet codemods on locked packages.
	 */
	promotePublished?: boolean
	/**
	 * Forwarded to `runRepoChecks`. Platform codemods pass `false` so legacy
	 * trees without README/AGENTS stay migratable. Omit (default true) for
	 * packageSave and other authoring lanes — same default as
	 * `publishFromExternalRef`.
	 * Remove when: a codemod rescan finds no published package that still uses these patterns.
	 */
	requirePackageDocs?: boolean
	/**
	 * Forwarded to `runRepoChecks`. Platform codemods pass `false` so legacy
	 * credential patterns stay migratable until phase 2/3 of #3836. Omit
	 * (default true) for authoring publish.
	 * Remove when: issue #3836 phase 3 enforces credential stamps on every package.
	 */
	enforceCredentialStamp?: boolean
	/**
	 * When false, skip the throwing publish-check gate in bootstrap / loopback
	 * / package update sync. Community install persists an inert fork first and
	 * runs its own `runRepoChecks` to choose live vs `adaptation_required`;
	 * failing persist on check failure would break that path. Omit (default
	 * true) for packageSave — same gate strength as `publishFromExternalRef`.
	 */
	runPublishChecks?: boolean
}

function validateEntitySourceManifest(input: {
	entityKind: EntitySourceRow['entity_kind']
	content: string
	manifestPath: string
}) {
	switch (input.entityKind) {
		case 'package':
			parseAuthoredPackageJson({
				content: input.content,
				manifestPath: input.manifestPath,
			})
			return
		case 'repo':
			return
		default: {
			const entityKind: never = input.entityKind
			throw new Error(`Unsupported entity kind: ${String(entityKind)}`)
		}
	}
}

const assertPackageBootstrapUnlocked = Effect.fn(
	'source-sync.assertPackageBootstrapUnlocked',
)(function* (input: {
	env: Env
	userId: OwnerId
	source: EntitySourceRow
	allowLockedPublish?: boolean
}): Effect.fn.Return<void, unknown> {
	if (input.source.entity_kind !== 'package') return
	if (input.allowLockedPublish === true) return
	const lockedPackage = yield* legacy('loadLockedSavedPackage', () =>
		loadLockedSavedPackage({
			db: input.env.APP_DB,
			userId: input.userId,
			packageId: input.source.entity_id,
		}),
	)
	if (!lockedPackage) return
	return yield* Effect.fail(
		new Error(
			`Package "${lockedPackage.name}" is locked. Unlock it on the website before the first published snapshot can be created.`,
		),
	)
})

function canSyncArtifactSource(env: Env) {
	const runtimeEnv = env as Env & {
		REPO_SESSION?: DurableObjectNamespace | undefined
		APP_DB?: D1Database | undefined
		BUNDLE_ARTIFACTS_KV?: KVNamespace | undefined
	}
	return (
		hasArtifactsAccess(env) &&
		runtimeEnv.REPO_SESSION != null &&
		typeof runtimeEnv.APP_DB?.prepare === 'function' &&
		runtimeEnv.BUNDLE_ARTIFACTS_KV != null
	)
}

function buildSyncSessionId(sourceId: string) {
	return `${sourceSyncSessionIdPrefix}${sourceId}-${crypto.randomUUID()}`
}

const hasSnapshotOnlySourceRemote = Effect.fn(
	'source-sync.hasSnapshotOnlySourceRemote',
)(function* (env: Env, repoId: string) {
	if (!hasArtifactSourceSnapshotApi(env)) return false
	const repo = yield* legacy('resolveExistingArtifactSourceRepo', () =>
		resolveExistingArtifactSourceRepo(env, repoId),
	)
	const remote = repo
		? (yield* outbound('ArtifactRepo.info', () => repo.info(), {
				timeout: outboundTimeoutMs.http,
			}).pipe(Effect.mapError(outboundCause)))?.remote
		: undefined
	return (
		typeof remote === 'string' && isSnapshotOnlyArtifactsRemote(env, remote)
	)
})

export const syncArtifactSourceSnapshot = Effect.fn(
	'source-sync.syncArtifactSourceSnapshot',
)(function* (
	input: SyncArtifactSourceInput,
): Effect.fn.Return<string | null, unknown> {
	const sourceId = input.sourceId
	if (!sourceId || !canSyncArtifactSource(input.env)) {
		return null
	}
	const source = yield* legacy('getEntitySourceById', () =>
		getEntitySourceById(input.env.APP_DB, sourceId),
	)
	if (!source) return null
	// Per-user isolation: every caller passes the owning user's id (fleet
	// codemods pass the package owner, not the acting admin). A mismatch means
	// a bug upstream, so fail closed before any repo write.
	if (source.user_id !== input.userId) {
		return yield* Effect.fail(
			new Error(
				'Entity source ownership mismatch: refusing to sync a repo snapshot for another user.',
			),
		)
	}
	if (source.published_commit && input.existingHeadCommit) {
		return yield* Effect.fail(
			new Error(
				`Source "${source.id}" already has a published commit; existingHeadCommit is only valid for first publish from a forked dest HEAD.`,
			),
		)
	}
	const sessionId = buildSyncSessionId(source.id)
	const session = repoSessionRpc(input.env, sessionId)
	const editPaths = input.editPaths ? new Set(input.editPaths) : null
	const edits = Object.entries(input.files)
		.filter(([path]) => editPaths == null || editPaths.has(path))
		.map(([path, content]) => ({
			kind: 'write' as const,
			path,
			content,
		}))
	// Local dev without a git backend: a snapshot-only remote has no git to open a
	// session on, so every publish (first or update) writes a mock snapshot.
	const publishThroughLoopbackSnapshot = withSourceTiming(
		input.serverTiming,
		'mock-artifact-snapshot',
		Effect.gen(function* () {
			// The local-dev mock lane skips the RepoSession applyEdits gate, so
			// enforce the per-file limit here for dev/prod parity.
			const oversizedFile = findOversizedRepoSourceFile(
				Object.entries(input.files),
			)
			if (oversizedFile) {
				return yield* Effect.fail(
					new Error(buildRepoLargeFileMessage(oversizedFile)),
				)
			}
			// Plain repos have no manifest requirement (live-at-HEAD).
			if (source.entity_kind !== 'repo') {
				const manifestContent = input.files[source.manifest_path]
				if (typeof manifestContent !== 'string') {
					return yield* Effect.fail(
						new Error(
							`Manifest "${source.manifest_path}" was not found in the repo source.`,
						),
					)
				}
				yield* Effect.try({
					try: () =>
						validateEntitySourceManifest({
							entityKind: source.entity_kind,
							content: manifestContent,
							manifestPath: source.manifest_path,
						}),
					catch: (error) => error,
				})
			}
			// Same publish gate as bootstrapSource / publishFromExternalRef:
			// do not stamp published_commit or the published snapshot until
			// runRepoChecks passes on this tree. Community install opts out
			// via runPublishChecks: false (its own checks drive adaptation).
			if (
				source.entity_kind === 'package' &&
				input.runPublishChecks !== false
			) {
				const checks = yield* legacy('runRepoChecks', () =>
					runRepoChecks({
						workspace: createSnapshotFilesWorkspace(input.files),
						manifestPath: source.manifest_path,
						sourceRoot: source.source_root || '/',
						env: input.env,
						baseUrl: input.baseUrl,
						userId: input.userId,
						sourceId: source.id,
						...(input.expectedPackageScope !== undefined
							? { expectedPackageScope: input.expectedPackageScope }
							: {}),
						...(input.requirePackageDocs === false
							? { requirePackageDocs: false }
							: {}),
						...(input.enforceCredentialStamp === false
							? { enforceCredentialStamp: false }
							: {}),
					}),
				)
				if (!checks.ok) {
					return yield* Effect.fail(createRepoChecksError(checks.results))
				}
			}
			const snapshot = yield* legacy('writeArtifactSourceSnapshot', () =>
				writeArtifactSourceSnapshot({
					env: input.env,
					repoId: source.repo_id,
					files: input.files,
				}),
			)
			yield* legacy('writePublishedSourceSnapshot', () =>
				writePublishedSourceSnapshot({
					env: input.env,
					source: {
						...source,
						published_commit: snapshot.published_commit,
					},
					files: input.files,
				}),
			)
			yield* Effect.gen(function* () {
				yield* legacy('updateEntitySource', () =>
					updateEntitySource(input.env.APP_DB, {
						id: source.id,
						userId: source.user_id,
						publishedCommit: snapshot.published_commit,
						manifestPath: source.manifest_path,
						sourceRoot: source.source_root,
					}),
				)
			}).pipe(
				Effect.catch((error) =>
					Effect.gen(function* () {
						yield* kv('source-sync.deleteSnapshot', () =>
							input.env.BUNDLE_ARTIFACTS_KV.delete(
								buildPublishedSourceSnapshotKvKey({
									sourceId: source.id,
									publishedCommit: snapshot.published_commit,
								}),
							),
						).pipe(Effect.mapError(outboundCause))
						return yield* Effect.fail(error)
					}),
				),
			)
			yield* legacy('storePublishedCredentialNeeds', () =>
				storePublishedCredentialNeeds({
					env: input.env,
					source,
					publishedCommit: snapshot.published_commit,
					files: input.files,
				}),
			)
			yield* legacy('storePublishedCredentialStamp', () =>
				storePublishedCredentialStamp({
					env: input.env,
					source,
					publishedCommit: snapshot.published_commit,
					files: input.files,
				}),
			)
			return snapshot.published_commit
		}),
	)
	// A publish paused for credential needs approval keeps its session: the
	// approval re-runs the publish from it.
	let keepSession = false
	return yield* Effect.gen(function* () {
		if (!source.published_commit) {
			yield* assertPackageBootstrapUnlocked({
				env: input.env,
				userId: input.userId,
				source,
				allowLockedPublish: input.allowLockedPublish,
			})
			const requestedByUserId = input.requestedByUserId
			if (source.entity_kind === 'package' && requestedByUserId !== undefined) {
				yield* legacy('recordPackageAppPublish', () =>
					recordPackageAppPublish({
						db: input.env.APP_DB,
						scope: { orgId: source.user_id, packageId: source.entity_id },
						personId: requestedByUserId,
					}),
				)
			}
			if (
				input.bootstrapAccess?.remote &&
				isSnapshotOnlyArtifactsRemote(
					input.env,
					input.bootstrapAccess.remote,
				) &&
				input.existingHeadCommit == null
			) {
				return yield* publishThroughLoopbackSnapshot
			}
			const bootstrapResult = yield* withSourceTiming(
				input.serverTiming,
				'bootstrap-source',
				Effect.gen(function* () {
					const result = yield* durableObject(
						'RepoSession.bootstrapSource',
						() =>
							session.bootstrapSource({
								sessionId,
								sourceId: source.id,
								userId: input.userId,
								edits,
								bootstrapAccess: input.bootstrapAccess ?? null,
								...(input.existingHeadCommit
									? { existingHeadCommit: input.existingHeadCommit }
									: {}),
								...(input.expectedPackageScope !== undefined
									? { expectedPackageScope: input.expectedPackageScope }
									: {}),
								...(input.requirePackageDocs === false
									? { requirePackageDocs: false }
									: {}),
								...(input.enforceCredentialStamp === false
									? { enforceCredentialStamp: false }
									: {}),
								...(input.runPublishChecks === false
									? { runPublishChecks: false }
									: {}),
							}),
					).pipe(Effect.mapError(outboundCause))
					if (input.serverTiming && result.serverTiming) {
						input.serverTiming.push(...result.serverTiming)
					}
					return result
				}),
			)
			const snapshotFiles = bootstrapResult.files ?? input.files
			if (
				input.existingHeadCommit &&
				(bootstrapResult.files == null ||
					Object.keys(bootstrapResult.files).length === 0)
			) {
				return yield* Effect.fail(
					new Error(
						`Source "${source.id}" first-publish from dest HEAD produced no workspace snapshot.`,
					),
				)
			}
			// bootstrapSource stored the published snapshot before it set
			// `published_commit`.
			yield* legacy('storePublishedCredentialNeeds', () =>
				storePublishedCredentialNeeds({
					env: input.env,
					source,
					publishedCommit: bootstrapResult.publishedCommit,
					files: snapshotFiles,
				}),
			)
			yield* legacy('storePublishedCredentialStamp', () =>
				storePublishedCredentialStamp({
					env: input.env,
					source,
					publishedCommit: bootstrapResult.publishedCommit,
					files: snapshotFiles,
				}),
			)
			return bootstrapResult.publishedCommit
		}
		if (
			input.existingHeadCommit == null &&
			(yield* hasSnapshotOnlySourceRemote(input.env, source.repo_id))
		) {
			return yield* publishThroughLoopbackSnapshot
		}
		yield* durableObject('RepoSession.openSession', () =>
			session.openSession({
				sessionId,
				sourceId: source.id,
				userId: input.userId,
				baseUrl: input.baseUrl,
				sourceRoot: source.source_root,
			}),
		).pipe(Effect.mapError(outboundCause))
		yield* durableObject('RepoSession.applyEdits', () =>
			session.applyEdits({
				sessionId,
				userId: input.userId,
				edits,
				dryRun: false,
				rollbackOnError: true,
			}),
		).pipe(Effect.mapError(outboundCause))
		// packageSave updates previously used publishSession({ force: true }),
		// which skipped the check-status gate. For packages, run the same
		// runRepoChecks path publishFromExternalRef uses, then publish without
		// force so the session check-status contract still holds. Destructive
		// overwrite still needs force for history rewrite / force-push, but
		// only after checks pass. When runPublishChecks is false (community
		// inert-fork lane), skip validators and stamp an accepted check-status
		// so publishSession proceeds without force — force alone would trip
		// assertPackageSourceOverwriteAllowed without destructiveOverwriteConfirmed.
		const forcePublish =
			source.entity_kind !== 'package' ||
			input.destructiveOverwriteConfirmed === true
		if (source.entity_kind === 'package' && input.runPublishChecks !== false) {
			const checkRun = yield* durableObject('RepoSession.runChecks', () =>
				session.runChecks({
					sessionId,
					userId: input.userId,
					...(input.expectedPackageScope !== undefined
						? { expectedPackageScope: input.expectedPackageScope }
						: {}),
					...(input.requirePackageDocs === false
						? { requirePackageDocs: false }
						: {}),
					...(input.enforceCredentialStamp === false
						? { enforceCredentialStamp: false }
						: {}),
				}),
			).pipe(Effect.mapError(outboundCause))
			if (!checkRun.ok) {
				return yield* Effect.fail(createRepoChecksError(checkRun.results))
			}
		} else if (
			source.entity_kind === 'package' &&
			input.runPublishChecks === false
		) {
			yield* durableObject('RepoSession.acceptCurrentTreeForPublish', () =>
				session.acceptCurrentTreeForPublish({
					sessionId,
					userId: input.userId,
				}),
			).pipe(Effect.mapError(outboundCause))
		}
		const publishResult = yield* durableObject(
			'RepoSession.publishSession',
			() =>
				session.publishSession({
					sessionId,
					userId: input.userId,
					...(forcePublish ? { force: true } : {}),
					...(input.destructiveOverwriteConfirmed === true
						? { destructiveOverwriteConfirmed: true }
						: {}),
					...(input.privateVisibilityChangeConfirmed === true
						? { privateVisibilityChangeConfirmed: true }
						: {}),
					...(input.expectedPackageScope !== undefined
						? { expectedPackageScope: input.expectedPackageScope }
						: {}),
					...(input.commitMessage !== undefined
						? { commitMessage: input.commitMessage }
						: {}),
					...(input.allowLockedPublish === true
						? { allowLockedPublish: true }
						: {}),
					...(input.credentialNeedsApproved === true
						? { credentialNeedsApproved: true }
						: {}),
					...(input.requestedByUserId !== undefined
						? { requestedByUserId: input.requestedByUserId }
						: {}),
					...(input.promotePublished === false
						? { promotePublished: false }
						: {}),
				}),
		).pipe(Effect.mapError(outboundCause))
		switch (publishResult.status) {
			case 'ok':
				break
			case 'locked':
				return yield* Effect.fail(
					new PackagePublishLockedError({
						packageId: publishResult.packageId,
						packageName: publishResult.packageName,
						pendingCommit: publishResult.pendingCommit,
						currentPublishedCommit: publishResult.currentPublishedCommit,
					}),
				)
			case 'approval_required':
				keepSession = true
				return yield* Effect.fail(
					new PackageCredentialNeedsApprovalError(publishResult.approval),
				)
			case 'checks_outdated':
			case 'base_moved':
				return yield* Effect.fail(new Error(publishResult.message))
			default: {
				const exhaustive: never = publishResult
				return yield* Effect.fail(
					new Error(`Unknown publish status: ${String(exhaustive)}`),
				)
			}
		}
		// publishSession persists the workspace snapshot to
		// BUNDLE_ARTIFACTS_KV and reverts entity_sources.published_commit
		// itself if that KV write fails, so a second snapshot write with
		// its own revert here would be redundant on
		// success and actively harmful on failure: its revert would undo
		// the consistent D1+KV state that publishSession already
		// established, while leaving the repo session row marked
		// status: 'published' with the new base_commit. See
		// repo-session-do.ts publishSession for the internal snapshot
		// persistence and rollback.
		return publishResult.publishedCommit
	}).pipe(
		Effect.ensuring(
			Effect.suspend(() => {
				if (keepSession) return Effect.void
				// Best effort only; publish/apply failures should preserve the root cause.
				return withSourceTiming(
					input.serverTiming,
					'discard-session',
					durableObject('RepoSession.discardSession', () =>
						session.discardSession({ sessionId, userId: input.userId }),
					).pipe(Effect.ignore),
				)
			}),
		),
	)
})

export {
	kodyPublishedBranchName,
	kodyPublishedRef,
	syncPublishedSourceSnapshotOnly,
	type SyncPublishedSourceOnlyInput,
} from './published-source-sync.ts'
