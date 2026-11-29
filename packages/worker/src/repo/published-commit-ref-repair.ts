// effect-edge: Artifacts retry helper expects a Promise callback
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { listOwnerIdsPendingDeletion } from '#worker/account/owner-deletion-state.ts'
import { listSavedPackagesPage } from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { readPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	listArtifactServerRefs,
	resolveExistingArtifactSourceRepo,
} from './artifacts.ts'
import { runArtifactsGitWithRetry } from './artifacts-git-retry.ts'
import {
	confirmRemoteRefAtCommit,
	toFullBranchRef,
} from './confirm-remote-ref.ts'
import { getEntitySourceById } from './entity-sources.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import { finalizePublishedEntitySource } from './external-publish.ts'
import { loadIsomorphicGit } from './isomorphic-git-lazy.ts'
import { syncWorkspaceFiles } from './published-source-sync.ts'
import { listRepoSessionsBySource, updateRepoSession } from './repo-sessions.ts'
import type { EntitySourceRow } from './types.ts'

/**
 * Repair for package sources whose `published_commit` is not reachable from
 * any Artifacts ref (a publish advanced the pointer but the git ref update
 * never landed). The published source snapshot in KV is the surviving copy of
 * that tree. Apply commits that exact tree as a fast-forward child of the
 * current default-branch tip, confirms the ref, moves sessions that pointed at
 * the lost commit, and then advances `published_commit` through the normal
 * finalize path. Nothing is deleted; the prior records and refs are backed up
 * to KV first.
 */

export const publishedCommitRefRepairScanLimitDefault = 50
export const publishedCommitRefRepairScanLimitMax = 200
export const publishedCommitRefRepairApplyLimitMax = 3
const scanPageSize = 50
const maxScanPages = 20

const repairCommitAuthor = {
	name: 'Kody Source Repair',
	email: 'source-repair@local.invalid',
}

const repairBranch = 'kody-source-repair'

export type PublishedCommitRefRepairStatus =
	| 'consistent'
	| 'repairable'
	| 'unrecoverable'
	| 'repaired'
	| 'skipped_unpublished'
	| 'skipped_owner_deleting'
	| 'failed'

export type PublishedCommitRefRepairOutcome = {
	packageId: string
	ownerUserId: string
	sourceId: string
	publishedCommit: string | null
	outcome: PublishedCommitRefRepairStatus
	defaultBranch?: string
	defaultBranchHead?: string | null
	repairedCommit?: string
	movedSessionIds?: Array<string>
	backupKey?: string
	error?: string
}

export type PublishedCommitRefRepairResult = {
	dryRun: boolean
	scannedPackages: number
	consistent: number
	repairable: number
	unrecoverable: number
	repaired: number
	failed: number
	skippedUnpublished: number
	/**
	 * Packages whose owner is mid-deletion or deleted. Account deletion or the
	 * purge lane owns their storage, so they are counted and not inspected.
	 */
	skippedOwnerDeleting: number
	nextCursor: string | null
	outcomes: Array<PublishedCommitRefRepairOutcome>
}

type GitApi = Awaited<ReturnType<typeof loadIsomorphicGit>>

type RemoteInspection = {
	remote: string
	token: string
	defaultBranch: string
	defaultBranchHead: string | null
	refs: Array<{ ref: string; oid: string }>
	reachable: boolean
	workspace: ReturnType<typeof createEphemeralGitWorkspace> | null
	gitApi: GitApi | null
}

export function buildPublishedCommitRefRepairBackupKey(input: {
	sourceId: string
	publishedCommit: string
	at: string
}) {
	return `source-ref-repair-backup:v1:${input.sourceId}:${input.publishedCommit}:${input.at}`
}

/**
 * True when some advertised ref tip is the published commit. Most healthy
 * packages stop here; only the rest need a history walk.
 */
export function isPublishedCommitAdvertised(input: {
	refs: ReadonlyArray<{ ref: string; oid: string }>
	publishedCommit: string
}) {
	return input.refs.some(
		(entry) =>
			entry.ref.startsWith('refs/') && entry.oid === input.publishedCommit,
	)
}

const repairIo = <A>(operation: string, work: () => PromiseLike<A>) =>
	outbound(operation, work, { timeout: Number.POSITIVE_INFINITY }).pipe(
		Effect.mapError(outboundCause),
	)

const inspectRemote = Effect.fn('published-commit-ref-repair.inspectRemote')(
	function* (input: {
		env: Env
		source: EntitySourceRow
		publishedCommit: string
		scope: 'read' | 'write'
		keepWorkspace: boolean
	}): Effect.fn.Return<RemoteInspection, unknown> {
		const repo = yield* legacy('resolveExistingArtifactSourceRepo', () =>
			resolveExistingArtifactSourceRepo(input.env, input.source.repo_id),
		)
		if (!repo) {
			return yield* Effect.fail(
				new Error(`Artifact repo "${input.source.repo_id}" was not found.`),
			)
		}
		const info = yield* repairIo('repo.info', () => repo.info())
		if (!info?.remote) {
			return yield* Effect.fail(
				new Error('Artifact repo remote URL is unavailable.'),
			)
		}
		const { remote } = info
		const token = (yield* repairIo('repo.createToken', () =>
			repo.createToken(input.scope, input.scope === 'write' ? 1800 : 300),
		)).plaintext
		const defaultBranch = info.defaultBranch || 'main'
		const refs = (yield* legacy('listArtifactServerRefs', () =>
			listArtifactServerRefs({ remote, token }),
		)).filter((entry): entry is { ref: string; oid: string } =>
			Boolean(entry.ref && entry.oid),
		)
		const defaultBranchHead =
			refs.find((entry) => entry.ref === toFullBranchRef(defaultBranch))?.oid ??
			null
		if (
			isPublishedCommitAdvertised({
				refs,
				publishedCommit: input.publishedCommit,
			}) &&
			!input.keepWorkspace
		) {
			return {
				remote: info.remote,
				token,
				defaultBranch,
				defaultBranchHead,
				refs,
				reachable: true,
				workspace: null,
				gitApi: null,
			}
		}
		// Walk every advertised branch's history: a published commit that is an
		// ancestor of some tip (for example HEAD ahead after a git-lane push) is
		// still durable.
		const gitApi = yield* legacy('loadIsomorphicGit', () => loadIsomorphicGit())
		const { git, http } = gitApi
		const auth = buildArtifactsGitAuth({ token })
		const workspace = yield* legacy('runArtifactsGitWithRetry', () =>
			runArtifactsGitWithRetry(() =>
				runEdge(
					Effect.gen(function* () {
						const next = createEphemeralGitWorkspace()
						yield* repairIo('git.init', () =>
							git.init({ fs: next.fs, dir: next.dir }),
						)
						yield* repairIo('git.addRemote', () =>
							git.addRemote({
								fs: next.fs,
								dir: next.dir,
								remote: 'origin',
								url: buildAuthenticatedArtifactsRemote({ remote, token }),
							}),
						)
						yield* repairIo('git.fetch', () =>
							git.fetch({
								fs: next.fs,
								http,
								dir: next.dir,
								remote: 'origin',
								singleBranch: false,
								tags: false,
								onAuth: () => auth,
							}),
						)
						return next
					}),
				),
			),
		)
		const reachable = yield* repairIo('git.readCommit', () =>
			git.readCommit({
				fs: workspace.fs,
				dir: workspace.dir,
				oid: input.publishedCommit,
			}),
		).pipe(Effect.match({ onSuccess: () => true, onFailure: () => false }))
		return {
			remote: info.remote,
			token,
			defaultBranch,
			defaultBranchHead,
			refs,
			reachable,
			workspace,
			gitApi,
		}
	},
)

/**
 * Apply the repair for one package source. Callers must have classified it
 * as `repairable` in the same run.
 */
const applyRepair = Effect.fn('published-commit-ref-repair.applyRepair')(
	function* (input: {
		env: Env
		baseUrl: string
		source: EntitySourceRow
		publishedCommit: string
		inspection: RemoteInspection
		files: Record<string, string>
		rebuildArtifacts: (input: {
			sourceId: string
			userId: OwnerId
			publishedCommit: string
		}) => Promise<void>
	}): Effect.fn.Return<
		{
			repairedCommit: string
			movedSessionIds: Array<string>
			backupKey: string
		},
		unknown
	> {
		const { inspection, source } = input
		const kv = input.env.BUNDLE_ARTIFACTS_KV
		if (!kv)
			return yield* Effect.fail(
				new Error('BUNDLE_ARTIFACTS_KV binding is required.'),
			)
		if (!inspection.workspace || !inspection.gitApi) {
			return yield* Effect.fail(new Error('Repair needs a fetched workspace.'))
		}
		const { defaultBranchHead } = inspection
		if (!defaultBranchHead) {
			return yield* Effect.fail(
				new Error(
					`Default branch "${inspection.defaultBranch}" has no tip to build on.`,
				),
			)
		}
		const sessions = yield* listRepoSessionsBySource(input.env, {
			userId: source.user_id as OwnerId,
			sourceId: source.id,
		})
		const affectedSessions = sessions.filter(
			(session) =>
				session.base_commit === input.publishedCommit ||
				session.last_checkpoint_commit === input.publishedCommit,
		)
		// 1. Back up the current records and ref advertisement before any write.
		const at = DateTime.formatIso(yield* DateTime.now)
		const backupKey = buildPublishedCommitRefRepairBackupKey({
			sourceId: source.id,
			publishedCommit: input.publishedCommit,
			at,
		})
		yield* repairIo('kv.put', () =>
			kv.put(
				backupKey,
				JSON.stringify({
					version: 1,
					createdAt: at,
					source,
					defaultBranch: inspection.defaultBranch,
					defaultBranchHead: inspection.defaultBranchHead,
					refs: inspection.refs,
					sessions: affectedSessions,
					snapshotPublishedCommit: input.publishedCommit,
				}),
			),
		)
		// 2. Commit the published snapshot tree on top of the current tip.
		const { git, http } = inspection.gitApi
		const workspace = inspection.workspace
		yield* repairIo('git.branch', () =>
			git.branch({
				fs: workspace.fs,
				dir: workspace.dir,
				ref: repairBranch,
				object: defaultBranchHead,
				checkout: true,
				force: true,
			}),
		)
		yield* repairIo('git.checkout', () =>
			git.checkout({
				fs: workspace.fs,
				dir: workspace.dir,
				ref: repairBranch,
				force: true,
			}),
		)
		yield* syncWorkspaceFiles({
			git,
			filesystem: workspace.filesystem,
			fs: workspace.fs,
			dir: workspace.dir,
			files: input.files,
		})
		const repairedCommit = yield* repairIo('git.commit', () =>
			git.commit({
				fs: workspace.fs,
				dir: workspace.dir,
				message: `Restore published source ${input.publishedCommit}\n\nThe published commit was not reachable from any ref. This commit restores\nits tree from the published source snapshot.\n`,
				author: repairCommitAuthor,
				committer: repairCommitAuthor,
			}),
		)
		// 3. Fast-forward the default branch (never force) and confirm it landed.
		const auth = buildArtifactsGitAuth({ token: inspection.token })
		yield* repairIo('git.push', () =>
			git.push({
				fs: workspace.fs,
				http,
				dir: workspace.dir,
				remote: 'origin',
				ref: repairBranch,
				remoteRef: inspection.defaultBranch,
				onAuth: () => auth,
			}),
		)
		yield* legacy('confirmRemoteRefAtCommit', () =>
			confirmRemoteRefAtCommit({
				remote: inspection.remote,
				token: inspection.token,
				ref: inspection.defaultBranch,
				commit: repairedCommit,
			}),
		)
		// 4. Move session branches and records that pointed at the lost commit.
		const movedSessionIds: Array<string> = []
		for (const session of affectedSessions) {
			if (session.session_branch) {
				yield* repairIo('git.push', () =>
					git.push({
						fs: workspace.fs,
						http,
						dir: workspace.dir,
						remote: 'origin',
						ref: repairBranch,
						remoteRef: session.session_branch,
						force: true,
						onAuth: () => auth,
					}),
				)
				yield* legacy('confirmRemoteRefAtCommit', () =>
					confirmRemoteRefAtCommit({
						remote: inspection.remote,
						token: inspection.token,
						ref: session.session_branch,
						commit: repairedCommit,
					}),
				)
			}
			yield* updateRepoSession(input.env, {
				id: session.id,
				userId: session.user_id,
				...(session.base_commit === input.publishedCommit
					? { baseCommit: repairedCommit }
					: {}),
				...(session.last_checkpoint_commit === input.publishedCommit
					? { lastCheckpointCommit: repairedCommit }
					: {}),
			})
			movedSessionIds.push(session.id)
		}
		// 5. Advance published_commit only if nobody published meanwhile.
		const live = yield* legacy('getEntitySourceById', () =>
			getEntitySourceById(input.env.APP_DB, source.id),
		)
		if (live?.published_commit !== input.publishedCommit) {
			return yield* Effect.fail(
				new Error(
					`published_commit moved to "${live?.published_commit ?? 'none'}" during repair; the default branch now holds ${repairedCommit}. Re-run the scan.`,
				),
			)
		}
		yield* legacy('finalizePublishedEntitySource', () =>
			finalizePublishedEntitySource({
				env: input.env,
				source: live,
				publishedCommit: repairedCommit,
				files: input.files,
				baseUrl: live.source_root,
				rebuildPackageArtifacts: false,
				// Repair re-points the already published tree; a package lock blocks
				// new content, not restoring what is already live.
				allowLockedPublish: true,
			}),
		)
		yield* repairIo('input.rebuildArtifacts', () =>
			input.rebuildArtifacts({
				sourceId: live.id,
				userId: live.user_id as OwnerId,
				publishedCommit: repairedCommit,
			}),
		)
		return { repairedCommit, movedSessionIds, backupKey }
	},
)

const listCandidatePackages = Effect.fn(
	'published-commit-ref-repair.listCandidatePackages',
)(function* (input: {
	env: Env
	afterId: string | null
	limit: number
	packageIds?: ReadonlySet<string>
}) {
	const packages: Array<SavedPackageRecord> = []
	const skippedOwnerDeleting: Array<SavedPackageRecord> = []
	let cursor = input.afterId
	for (let pages = 1; ; pages += 1) {
		const page = yield* legacy('listSavedPackagesPage', () =>
			listSavedPackagesPage(input.env.APP_DB, {
				afterId: cursor,
				limit: scanPageSize,
			}),
		)
		if (page.length === 0) {
			return { packages, nextCursor: null, skippedOwnerDeleting }
		}
		const ownersPendingDeletion = yield* legacy(
			'listOwnerIdsPendingDeletion',
			() =>
				listOwnerIdsPendingDeletion(
					input.env.APP_DB,
					page
						.filter(
							(savedPackage) =>
								!input.packageIds || input.packageIds.has(savedPackage.id),
						)
						.map((savedPackage) => savedPackage.userId),
				),
		)
		for (const savedPackage of page) {
			cursor = savedPackage.id
			if (input.packageIds && !input.packageIds.has(savedPackage.id)) continue
			if (ownersPendingDeletion.has(savedPackage.userId)) {
				skippedOwnerDeleting.push(savedPackage)
				continue
			}
			packages.push(savedPackage)
			if (packages.length >= input.limit) {
				return {
					packages,
					nextCursor: savedPackage.id,
					skippedOwnerDeleting,
				}
			}
		}
		if (page.length < scanPageSize) {
			return { packages, nextCursor: null, skippedOwnerDeleting }
		}
		if (pages >= maxScanPages) {
			return { packages, nextCursor: cursor, skippedOwnerDeleting }
		}
	}
})

export const runPublishedCommitRefRepair = Effect.fn(
	'published-commit-ref-repair.runPublishedCommitRefRepair',
)(function* (input: {
	env: Env
	baseUrl: string
	dryRun?: boolean
	afterId?: string | null
	limit?: number
	packageIds?: ReadonlyArray<string>
	rebuildArtifacts: (input: {
		sourceId: string
		userId: OwnerId
		publishedCommit: string
	}) => Promise<void>
}): Effect.fn.Return<PublishedCommitRefRepairResult, unknown> {
	const dryRun = input.dryRun !== false
	const packageIds = input.packageIds?.length
		? new Set(input.packageIds.map((id) => id.trim()).filter(Boolean))
		: undefined
	if (!dryRun && !packageIds) {
		return yield* Effect.fail(
			new Error(
				'Apply requires explicit packageIds. Run a dry-run scan first and pass the repairable package ids.',
			),
		)
	}
	const limit = Math.max(
		1,
		Math.min(
			input.limit ?? publishedCommitRefRepairScanLimitDefault,
			dryRun
				? publishedCommitRefRepairScanLimitMax
				: publishedCommitRefRepairApplyLimitMax,
		),
	)
	const { packages, nextCursor, skippedOwnerDeleting } =
		yield* listCandidatePackages({
			env: input.env,
			afterId: input.afterId ?? null,
			limit,
			packageIds,
		})
	const result: PublishedCommitRefRepairResult = {
		dryRun,
		scannedPackages: packages.length,
		consistent: 0,
		repairable: 0,
		unrecoverable: 0,
		repaired: 0,
		failed: 0,
		skippedUnpublished: 0,
		skippedOwnerDeleting: skippedOwnerDeleting.length,
		nextCursor,
		outcomes: [],
	}
	// Explicit requests list every requested package, so name the skipped ones.
	if (packageIds) {
		for (const savedPackage of skippedOwnerDeleting) {
			result.outcomes.push({
				packageId: savedPackage.id,
				ownerUserId: savedPackage.userId,
				sourceId: savedPackage.sourceId,
				publishedCommit: null,
				outcome: 'skipped_owner_deleting',
			})
		}
	}
	for (const savedPackage of packages) {
		const base = {
			packageId: savedPackage.id,
			ownerUserId: savedPackage.userId,
			sourceId: savedPackage.sourceId,
		}
		let publishedCommit: string | null = null
		yield* Effect.gen(function* () {
			const source = yield* legacy('getEntitySourceById', () =>
				getEntitySourceById(input.env.APP_DB, savedPackage.sourceId),
			)
			publishedCommit = source?.published_commit?.trim() || null
			if (!source || source.entity_kind !== 'package' || !publishedCommit) {
				result.skippedUnpublished += 1
				result.outcomes.push({
					...base,
					publishedCommit,
					outcome: 'skipped_unpublished',
				})
				return
			}
			const inspection = yield* inspectRemote({
				env: input.env,
				source,
				publishedCommit,
				scope: dryRun ? 'read' : 'write',
				keepWorkspace: !dryRun,
			})
			const detail = {
				defaultBranch: inspection.defaultBranch,
				defaultBranchHead: inspection.defaultBranchHead,
			}
			if (inspection.reachable) {
				result.consistent += 1
				// Healthy packages are counted, not listed, to keep pages small.
				if (packageIds) {
					result.outcomes.push({
						...base,
						...detail,
						publishedCommit,
						outcome: 'consistent',
					})
				}
				return
			}
			const snapshot = yield* legacy('readPublishedSourceSnapshot', () =>
				readPublishedSourceSnapshot({
					env: input.env,
					sourceId: source.id,
					publishedCommit,
				}),
			)
			const files = snapshot?.files
			if (
				!files ||
				typeof files[source.manifest_path] !== 'string' ||
				Object.keys(files).length === 0
			) {
				result.unrecoverable += 1
				result.outcomes.push({
					...base,
					...detail,
					publishedCommit,
					outcome: 'unrecoverable',
					error:
						'No published source snapshot exists for the unreachable published commit.',
				})
				return
			}
			if (dryRun) {
				result.repairable += 1
				result.outcomes.push({
					...base,
					...detail,
					publishedCommit,
					outcome: 'repairable',
				})
				return
			}
			const repaired = yield* applyRepair({
				env: input.env,
				baseUrl: input.baseUrl,
				source,
				publishedCommit,
				inspection,
				files,
				rebuildArtifacts: input.rebuildArtifacts,
			})
			result.repaired += 1
			result.outcomes.push({
				...base,
				...detail,
				publishedCommit,
				outcome: 'repaired',
				...repaired,
			})
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					result.failed += 1
					result.outcomes.push({
						...base,
						publishedCommit,
						outcome: 'failed',
						error: getErrorMessage(error),
					})
				}),
			),
		)
	}
	return result
})
