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
import {
	claimEntitySourcePublishAttempt,
	getEntitySourceById,
	moveEntitySourcePublishedCommit,
} from './entity-sources.ts'
import { PublishSupersededError } from './publish-superseded-error.ts'
import {
	buildRepoLargeFileMessage,
	findOversizedRepoSourceFile,
} from './large-file-policy.ts'
import { PackageCredentialNeedsApprovalError } from '#worker/credentials/credential-needs-approval.ts'
import { storePublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'
import { storePublishedCredentialStamp } from '#worker/credentials/credential-stamp-store.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { loadLockedSavedPackage } from '#worker/package-registry/package-publish-lock.ts'
import { recordPackageAppPublish } from '#worker/package-runtime/package-app-authority.ts'
import { repoSessionRpc } from './repo-session-rpc.ts'
import {
	buildPublishedSourceSnapshotKvKey,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import type { EntitySourceRow } from './types.ts'
import {
	pushServerTiming,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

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

export class PackageMergeRequestReadyError extends Error {
	readonly packageId: string
	readonly packageName: string
	readonly pendingCommit: string
	readonly currentPublishedCommit: string | null
	readonly branch: string
	readonly title: string
	readonly credentialNotice: string | null

	constructor(input: {
		packageId: string
		packageName: string
		pendingCommit: string
		currentPublishedCommit: string | null
		branch: string
		title: string
		credentialNotice: string | null
	}) {
		super('Protected package changes are ready for a merge request.')
		this.name = 'PackageMergeRequestReadyError'
		this.packageId = input.packageId
		this.packageName = input.packageName
		this.pendingCommit = input.pendingCommit
		this.currentPublishedCommit = input.currentPublishedCommit
		this.branch = input.branch
		this.title = input.title
		this.credentialNotice = input.credentialNotice
	}
}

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

async function hasSnapshotOnlySourceRemote(env: Env, repoId: string) {
	if (!hasArtifactSourceSnapshotApi(env)) return false
	const repo = await resolveExistingArtifactSourceRepo(env, repoId)
	const remote = (
		await withDeadline(
			{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
			() => repo?.info(),
		)
	)?.remote
	return (
		typeof remote === 'string' && isSnapshotOnlyArtifactsRemote(env, remote)
	)
}

export async function syncArtifactSourceSnapshot(
	input: SyncArtifactSourceInput,
): Promise<string | null> {
	if (!input.sourceId || !canSyncArtifactSource(input.env)) {
		return null
	}
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source) return null
	// Per-user isolation: every caller passes the owning user's id (fleet
	// codemods pass the package owner, not the acting admin). A mismatch means
	// a bug upstream, so fail closed before any repo write.
	if (source.user_id !== input.userId) {
		throw new Error(
			'Entity source ownership mismatch: refusing to sync a repo snapshot for another user.',
		)
	}
	const lockedUnpublishedPackage =
		!source.published_commit && source.entity_kind === 'package'
			? await loadLockedSavedPackage({
					db: input.env.APP_DB,
					userId: input.userId,
					packageId: source.entity_id,
				})
			: null
	if (source.published_commit && input.existingHeadCommit) {
		throw new Error(
			`Source "${source.id}" already has a published commit; existingHeadCommit is only valid for first publish from a forked dest HEAD.`,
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
	const publishThroughLoopbackSnapshot = () =>
		pushServerTiming(input.serverTiming, 'mock-artifact-snapshot', async () => {
			const attempt = await claimEntitySourcePublishAttempt(input.env.APP_DB, {
				id: source.id,
				userId: source.user_id,
			})
			if (attempt === null) throw new PublishSupersededError()
			// The local-dev mock lane skips the RepoSession applyEdits gate, so
			// enforce the per-file limit here for dev/prod parity.
			const oversizedFile = findOversizedRepoSourceFile(
				Object.entries(input.files),
			)
			if (oversizedFile) {
				throw new Error(buildRepoLargeFileMessage(oversizedFile))
			}
			// Plain repos have no manifest requirement (live-at-HEAD).
			if (source.entity_kind !== 'repo') {
				const manifestContent = input.files[source.manifest_path]
				if (typeof manifestContent !== 'string') {
					throw new Error(
						`Manifest "${source.manifest_path}" was not found in the repo source.`,
					)
				}
				validateEntitySourceManifest({
					entityKind: source.entity_kind,
					content: manifestContent,
					manifestPath: source.manifest_path,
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
				const checks = await runRepoChecks({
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
				})
				if (!checks.ok) {
					throw createRepoChecksError(checks.results)
				}
			}
			const snapshot = await writeArtifactSourceSnapshot({
				env: input.env,
				repoId: source.repo_id,
				files: input.files,
			})
			await writePublishedSourceSnapshot({
				env: input.env,
				source: {
					...source,
					published_commit: snapshot.published_commit,
				},
				files: input.files,
			})
			try {
				const moved = await moveEntitySourcePublishedCommit(input.env.APP_DB, {
					id: source.id,
					userId: source.user_id,
					attempt,
					expectedCommit: source.published_commit,
					publishedCommit: snapshot.published_commit,
					manifestPath: source.manifest_path,
					sourceRoot: source.source_root,
					externalCheckUntil: source.external_check_until,
				})
				if (!moved) throw new PublishSupersededError()
			} catch (error) {
				if (error instanceof PublishSupersededError) throw error
				await input.env.BUNDLE_ARTIFACTS_KV.delete(
					buildPublishedSourceSnapshotKvKey({
						sourceId: source.id,
						publishedCommit: snapshot.published_commit,
					}),
				)
				throw error
			}
			await storePublishedCredentialNeeds({
				env: input.env,
				source,
				publishedCommit: snapshot.published_commit,
				files: input.files,
			})
			await storePublishedCredentialStamp({
				env: input.env,
				source,
				publishedCommit: snapshot.published_commit,
				files: input.files,
			})
			return snapshot.published_commit
		})
	// A publish paused for credential needs approval keeps its session: the
	// approval re-runs the publish from it.
	let keepSession = false
	try {
		if (!source.published_commit && !lockedUnpublishedPackage) {
			if (
				source.entity_kind === 'package' &&
				input.requestedByUserId !== undefined
			) {
				await recordPackageAppPublish({
					db: input.env.APP_DB,
					scope: { orgId: source.user_id, packageId: source.entity_id },
					personId: input.requestedByUserId,
				})
			}
			if (
				input.bootstrapAccess?.remote &&
				isSnapshotOnlyArtifactsRemote(
					input.env,
					input.bootstrapAccess.remote,
				) &&
				input.existingHeadCommit == null
			) {
				return await publishThroughLoopbackSnapshot()
			}
			const bootstrapResult = await pushServerTiming(
				input.serverTiming,
				'bootstrap-source',
				async () => {
					const result = await withDeadline(
						{
							label: 'session.bootstrap_source',
							timeoutMs: outboundTimeoutMs.durableObjectLongWork,
						},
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
					)
					if (input.serverTiming && result.serverTiming) {
						input.serverTiming.push(...result.serverTiming)
					}
					return result
				},
			)
			const snapshotFiles = bootstrapResult.files ?? input.files
			if (
				input.existingHeadCommit &&
				(bootstrapResult.files == null ||
					Object.keys(bootstrapResult.files).length === 0)
			) {
				throw new Error(
					`Source "${source.id}" first-publish from dest HEAD produced no workspace snapshot.`,
				)
			}
			// bootstrapSource stored the published snapshot before it set
			// `published_commit`.
			await storePublishedCredentialNeeds({
				env: input.env,
				source,
				publishedCommit: bootstrapResult.publishedCommit,
				files: snapshotFiles,
			})
			await storePublishedCredentialStamp({
				env: input.env,
				source,
				publishedCommit: bootstrapResult.publishedCommit,
				files: snapshotFiles,
			})
			return bootstrapResult.publishedCommit
		}
		if (
			source.published_commit &&
			input.existingHeadCommit == null &&
			(await hasSnapshotOnlySourceRemote(input.env, source.repo_id))
		) {
			return await publishThroughLoopbackSnapshot()
		}
		await withDeadline(
			{
				label: 'session.open_session',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				session.openSession({
					sessionId,
					sourceId: source.id,
					userId: input.userId,
					baseUrl: input.baseUrl,
					sourceRoot: source.source_root,
				}),
		)
		await withDeadline(
			{
				label: 'session.apply_edits',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				session.applyEdits({
					sessionId,
					userId: input.userId,
					edits,
					dryRun: false,
					rollbackOnError: true,
				}),
		)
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
			const checkRun = await withDeadline(
				{
					label: 'session.run_checks',
					timeoutMs: outboundTimeoutMs.durableObjectLongWork,
				},
				() =>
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
			)
			if (!checkRun.ok) {
				throw createRepoChecksError(checkRun.results)
			}
		} else if (
			source.entity_kind === 'package' &&
			input.runPublishChecks === false
		) {
			await withDeadline(
				{
					label: 'session.accept_current_tree_for_publish',
					timeoutMs: outboundTimeoutMs.durableObjectLongWork,
				},
				() =>
					session.acceptCurrentTreeForPublish({
						sessionId,
						userId: input.userId,
					}),
			)
		}
		const publishResult = await withDeadline(
			{
				label: 'session.publish_session',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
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
		)
		switch (publishResult.status) {
			case 'ok':
				break
			case 'merge_request_ready':
				throw new PackageMergeRequestReadyError({
					packageId: publishResult.packageId,
					packageName: publishResult.packageName,
					pendingCommit: publishResult.pendingCommit,
					currentPublishedCommit: publishResult.currentPublishedCommit,
					branch: publishResult.branch,
					title: publishResult.title,
					credentialNotice: publishResult.credentialNotice,
				})
			case 'approval_required':
				keepSession = true
				throw new PackageCredentialNeedsApprovalError(publishResult.approval)
			case 'checks_outdated':
			case 'base_moved':
				throw new Error(publishResult.message)
			default: {
				const exhaustive: never = publishResult
				throw new Error(`Unknown publish status: ${String(exhaustive)}`)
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
	} finally {
		if (!keepSession) {
			await pushServerTiming(input.serverTiming, 'discard-session', () =>
				withDeadline(
					{
						label: 'session.discard_session',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => session.discardSession({ sessionId, userId: input.userId }),
				).catch(() => {
					// Best effort only; publish/apply failures should preserve the root cause.
				}),
			)
		}
	}
}

export {
	fastForwardPackageCodemodBranch,
	writePackageCodemodBranch,
	writePackageHistoryRepairBranch,
} from './published-source-sync.ts'
