import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	packageSourceFiles,
	storePublishedCredentialNeeds,
	UnresolvedStagedCredentialDependencyError,
} from '#worker/credentials/credential-needs-closure.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { summarizeInvocationError } from '#worker/package-invocations/invocation-error-summary.ts'
import { readPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import type { PublishedPackageArtifactBuildTarget } from '#worker/package-runtime/published-bundle-artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { putStagedJson } from '#worker/repo/chunked-kv-staging.ts'
import {
	createIsolatedArtifactRebuildRunner,
	isolatedArtifactRebuildStagingTtlSeconds,
} from '#worker/repo/isolated-artifact-rebuild.ts'
import { runPackageCheckArtifactBuild } from '#worker/repo/package-check-artifact-build.ts'
import { normalizeRepoWorkspacePath } from '#worker/repo/manifest.ts'
import { stagePackageTransferCommit } from '#worker/repo/published-source-sync.ts'
import type { TransferStagingFailure } from './approval-disposition.ts'
import { rewriteTransferRelease } from './renamed-release.ts'
import { StagedTransferCredentialNeedsUnavailable } from './staged-credential-needs.ts'

export type TransferStage = {
	packageId: string
	sourceId: string
	repoId: string
	expectedHead: string
	commit: string
	ref: string
	branch: string
	contentHash: string
	refHash: string
	filesKey: string
	expiresAt: number
	bundles: Array<{
		target: PublishedPackageArtifactBuildTarget
		key: string
		sha256: string
	}>
}

export type TransferStageFailure = {
	failure: TransferStagingFailure
	message?: string
	build_diagnostic?: {
		code: 'target_dependency_unavailable' | 'artifact_build_error'
		message: string
	}
}

function renamedBuildFailure(error: unknown): TransferStageFailure {
	const message = summarizeInvocationError(error)
	const missingDependency =
		/Saved package "(@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*)" was not found in this org\./iu.exec(
			message ?? '',
		)?.[1]
	return {
		failure: 'renamed_build_failed',
		build_diagnostic: missingDependency
			? {
					code: 'target_dependency_unavailable',
					message: `Dependency "${missingDependency}" could not be resolved in the target organization.`,
				}
			: {
					code: 'artifact_build_error',
					message:
						message ?? 'The renamed package artifacts could not be built.',
				},
	}
}

export async function stageRenamedTransferRelease(input: {
	env: Env
	baseUrl: string
	packageId: string
	sourceId: string
	from: { id: OwnerId; slug: string }
	to: { id: OwnerId; slug: string }
	targetName: string
	renames: ReadonlyMap<string, string>
}): Promise<{ stage: TransferStage } | TransferStageFailure> {
	const { env } = input
	let failure: TransferStagingFailure = 'published_source_read_failed'
	try {
		const source = await getEntitySourceById(env.APP_DB, input.sourceId)
		if (
			!source ||
			source.user_id !== input.from.id ||
			!source.published_commit
		) {
			return { failure: 'no_published_source' }
		}
		const snapshot = await readPublishedSourceSnapshot({
			env,
			sourceId: source.id,
			publishedCommit: source.published_commit,
		})
		if (!snapshot) return { failure: 'no_published_source' }
		failure = 'renamed_source_invalid'
		const rewritten = await rewriteTransferRelease({
			files: transferSnapshotRepoFiles(source, snapshot.files),
			manifestPath: source.manifest_path,
			targetName: input.targetName,
			fromSlug: input.from.slug,
			toSlug: input.to.slug,
			renames: input.renames,
		})
		const { files, manifestContent } = packageSourceFiles({
			source,
			files: rewritten.files,
		})
		if (!manifestContent) return { failure }
		failure = 'renamed_build_failed'
		const runner = createIsolatedArtifactRebuildRunner(env)
		if (!runner)
			return renamedBuildFailure('The artifact build runner is unavailable.')
		const expiresAt =
			Date.now() + isolatedArtifactRebuildStagingTtlSeconds * 1_000
		const stagingKey = await runner.stage({
			userId: input.to.id,
			sourceFiles: files,
		})
		const bundles: TransferStage['bundles'] = []
		try {
			const result = await runPackageCheckArtifactBuild({
				runner,
				stagingKey,
				manifestContent,
				userId: input.to.id,
				baseUrl: input.baseUrl,
				expectedPackageScope: input.to.slug,
				rootPackageId: input.packageId,
				saveStagedBundles: true,
				onStagedBundle: (target, bundle) => {
					bundles.push({ target, ...bundle })
				},
			})
			if (!result.ok) return renamedBuildFailure(result.message)
		} catch (error) {
			reportHandledError('stage-renamed-transfer-build', error)
			return renamedBuildFailure(error)
		} finally {
			await runner.discard(stagingKey)
		}
		const contentHash = await fingerprintTransferRelease(
			source.published_commit,
			rewritten.files,
			bundles,
		)
		const stageId = await sha256Hex(
			JSON.stringify([contentHash, input.packageId, crypto.randomUUID()]),
		)
		const filesKey = `package-transfer:files:${stageId}`
		await putStagedJson({
			kv: env.BUNDLE_ARTIFACTS_KV,
			key: filesKey,
			value: rewritten.files,
			expirationTtl: isolatedArtifactRebuildStagingTtlSeconds,
		})
		failure = 'staged_git_ref_unavailable'
		const git = await stagePackageTransferCommit({
			env,
			repoId: source.repo_id,
			publishedCommit: source.published_commit,
			contentHash: stageId,
			files: rewritten.files,
			editPaths: rewritten.edits,
			async beforePush(git) {
				try {
					await storePublishedCredentialNeeds({
						env,
						source: { ...source, user_id: input.to.id },
						publishedCommit: git.commit,
						files: rewritten.files,
						stagedTransfer: true,
					})
				} catch (error) {
					if (error instanceof UnresolvedStagedCredentialDependencyError)
						throw error
					throw new StagedTransferCredentialNeedsUnavailable(
						source.id,
						git.commit,
						error,
					)
				}
				await env.APP_DB.prepare(`INSERT INTO package_transfer_staged_releases
					(repo_id, ref, source_id, branch, old_commit, staged_commit, expires_at)
					VALUES (?, ?, ?, ?, ?, ?, ?)`)
					.bind(
						source.repo_id,
						git.ref,
						source.id,
						git.branch,
						source.published_commit,
						git.commit,
						expiresAt,
					)
					.run()
			},
		})
		return {
			stage: {
				packageId: input.packageId,
				sourceId: source.id,
				repoId: source.repo_id,
				expectedHead: source.published_commit,
				...git,
				contentHash,
				refHash: stageId,
				filesKey,
				expiresAt,
				bundles,
			},
		}
	} catch (error) {
		reportHandledError('stage-renamed-transfer-release', error)
		if (
			error instanceof StagedTransferCredentialNeedsUnavailable ||
			error instanceof UnresolvedStagedCredentialDependencyError
		)
			return {
				failure: 'staged_credential_needs_unavailable',
				message: error.message,
			}
		return failure === 'renamed_build_failed'
			? renamedBuildFailure(
					'Could not stage the package source for the artifact build.',
				)
			: { failure }
	}
}

export function transferSnapshotRepoFiles(
	source: Parameters<typeof packageSourceFiles>[0]['source'],
	files: Record<string, string>,
) {
	const root = normalizeRepoWorkspacePath(source.source_root).replace(
		/\/+$/,
		'',
	)
	if (!root || typeof files[source.manifest_path] === 'string') return files
	const local = packageSourceFiles({ source, files })
	if (!local.manifestContent) return files
	return Object.fromEntries(
		Object.entries(local.files).map(([path, content]) => [
			`${root}/${normalizeRepoWorkspacePath(path)}`,
			content,
		]),
	)
}

export async function fingerprintTransferRelease(
	parent: string,
	files: Record<string, string>,
	bundles: TransferStage['bundles'],
) {
	return await sha256Hex(
		JSON.stringify([
			parent,
			Object.entries(files).toSorted(([a], [b]) => a.localeCompare(b)),
			bundles
				.map(({ target, sha256 }) => JSON.stringify([target, sha256]))
				.toSorted(),
		]),
	)
}
