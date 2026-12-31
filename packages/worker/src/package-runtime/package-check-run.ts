import { checkCoverage } from '#universal/package-check-coverage.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	knownUnmappableCredentials,
	loadOnePackageUnmappableCredentials,
	unmappableCredentialOwnerNotice,
} from '#worker/credentials/package-unmappable-credentials.ts'
import { resolveOwnedPackageSource } from '#mcp/capabilities/packages/resolve-package-source.ts'
import { getPackageNameLeaf } from '#worker/package-registry/package-name.ts'
import {
	deferredBundleCheckMessage,
	type RepoCheckRunResult,
} from '#worker/repo/checks.ts'
import { createIsolatedArtifactRebuildRunner } from '#worker/repo/isolated-artifact-rebuild.ts'
import { runPackageCheckArtifactBuild } from '#worker/repo/package-check-artifact-build.ts'
import {
	packageCheckUploadKey,
	packageRunResultKey,
	type PackageCheckPrepareRequest,
	type PackageCheckPrepareResult,
} from '#worker/repo/package-check-upload.ts'
import {
	bindPublishHeavyWork,
	createIsolatedPublishWorkRunner,
} from '#worker/repo/publish-work.ts'
import {
	createRepoChecksError,
	RepoChecksPlatformError,
} from '#worker/repo/repo-checks-failed-error.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import type { WorkflowProjectionProgress } from '#worker/run-records/workflow-projection.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

type CheckResult = RepoCheckRunResult['results'][number]

/** The full check answer, stored in R2 under the run id. */
type PackageCheckRunResult = {
	kind: 'packageCheck'
	ok: boolean
	package_name: string | null
	checks: Array<{ kind: CheckResult['kind']; ok: boolean; message: string }>
	notices: Array<string>
}

/** What the run keeps as its workflow result: small, with no check text. */
export type PackageCheckRunSummary = {
	ok: boolean
	package_name: string | null
	failed_checks: number
}

export type PackageCheckRunParams = {
	upload_id: string
	owner_scope: string
	base_url: string
	skip_artifact_build?: boolean
}

export function readPackageCheckRunParams(
	params: Record<string, unknown> | undefined,
): PackageCheckRunParams {
	const read = (key: string) => {
		const value = params?.[key]
		if (typeof value !== 'string' || !value) {
			throw new Error(`packageCheck run is missing "${key}".`)
		}
		return value
	}
	return {
		upload_id: read('upload_id'),
		owner_scope: read('owner_scope'),
		base_url: read('base_url'),
		...(params?.skip_artifact_build === true
			? { skip_artifact_build: true }
			: {}),
	}
}

type StepRunner = <T>(name: string, run: () => Promise<T>) => Promise<T>

type PackageCheckPrepareStub = {
	runIsolatedPackageCheckPrepare(
		request: PackageCheckPrepareRequest,
	): Promise<PackageCheckPrepareResult>
}

type ExistingPackage = {
	kodyId: string
	packageId: string
	name: string
	source: Pick<EntitySourceRow, 'id' | 'manifest_path' | 'source_root'>
}

async function findExistingPackage(input: {
	env: Env
	userId: OwnerId
	ownerScope: string
	packageName: string | null
}): Promise<ExistingPackage | null> {
	if (!input.packageName) return null
	try {
		const existing = await resolveOwnedPackageSource({
			db: input.env.APP_DB,
			userId: input.userId,
			ownerScope: input.ownerScope,
			args: { kody_id: getPackageNameLeaf(input.packageName) },
			caller: null,
		})
		return {
			packageId: existing.packageId,
			kodyId: existing.kodyId,
			name: existing.name,
			source: {
				id: existing.source.id,
				manifest_path: existing.source.manifest_path,
				source_root: existing.source.source_root,
			},
		}
	} catch (error) {
		reportHandledError('find-existing-package-read', error)
		return null
	}
}

/**
 * A durable `packageCheck` run: what a git-push publish does after its clone,
 * saving nothing. Each phase is its own durable step and the heavy ones run in
 * throwaway `REPO_SESSION` isolates through the same publish work runner a
 * publish uses, so this isolate never holds the package tree. The full result
 * goes to R2 under the run id; the returned summary is all the workflow keeps.
 */
export async function runPackageCheckWorkflow(input: {
	env: Env
	userId: OwnerId
	workflowId: string
	params: PackageCheckRunParams
	/** Caller the run acts as, for the unmappable-credentials notice. */
	request: RequestContext | null
	step: StepRunner
	waitUntil: (work: Promise<unknown>) => void
	reportProgress: (progress: WorkflowProjectionProgress) => Promise<void>
}): Promise<PackageCheckRunSummary> {
	const { env, userId, params, step } = input
	const bucket = env.REPO_SESSION_BLOBS
	const uploadKey = packageCheckUploadKey(userId, params.upload_id)
	const skipArtifactBuild = params.skip_artifact_build === true
	const workRunner = createIsolatedPublishWorkRunner(env, skipArtifactBuild)
	if (!workRunner) {
		throw new Error(
			'packageCheck needs the REPO_SESSION and BUNDLE_ARTIFACTS_KV bindings.',
		)
	}
	const artifactRunner = createIsolatedArtifactRebuildRunner(env)
	let checkRepo: string | undefined
	const progress = async (value: WorkflowProjectionProgress) => {
		// A failed progress write must not fail the check.
		try {
			await input.reportProgress(checkRepo ? { ...value, checkRepo } : value)
		} catch (error) {
			reportHandledError('package-check-progress', error)
		}
	}
	const finish = async (result: Omit<PackageCheckRunResult, 'kind'>) =>
		await step('store check result', async () => {
			await withDeadline(
				{ label: 'bucket.put', timeoutMs: outboundTimeoutMs.r2 },
				() =>
					bucket.put(
						packageRunResultKey(userId, input.workflowId),
						JSON.stringify({
							kind: 'packageCheck',
							...result,
						} satisfies PackageCheckRunResult),
						{ httpMetadata: { contentType: 'application/json' } },
					),
			)
			await withDeadline(
				{ label: 'bucket.delete', timeoutMs: outboundTimeoutMs.r2 },
				() => bucket.delete(uploadKey),
			)
			await progress({
				phase: result.ok ? 'checks_passed' : 'checks_failed',
				message: result.ok
					? 'All checks passed.'
					: result.checks
							.filter((check) => !check.ok)
							.map((check) => check.kind)
							.join(', ') + ' failed.',
			})
			return {
				ok: result.ok,
				package_name: result.package_name,
				failed_checks: result.checks.filter((check) => !check.ok).length,
			}
		})

	const prepared = await step('prepare uploaded tree', async () => {
		await progress({ phase: 'prepare', message: 'Reading the uploaded tree.' })

		const stub = env.REPO_SESSION.get(
			env.REPO_SESSION.idFromName(
				`package-check-prepare-${userId}-${crypto.randomUUID()}`,
			),
		) as unknown as PackageCheckPrepareStub
		return await withDeadline(
			{
				label: 'stub.run_isolated_package_check_prepare',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				stub.runIsolatedPackageCheckPrepare({
					userId,
					uploadId: params.upload_id,
				}),
		)
	})
	if (!prepared.ok) {
		return await finish({
			ok: false,
			package_name: prepared.packageName,
			notices: [],
			checks: [{ kind: 'manifest', ok: false, message: prepared.message }],
		})
	}
	try {
		const existing = await step('resolve existing package', async () =>
			findExistingPackage({
				env,
				userId,
				ownerScope: params.owner_scope,
				packageName: prepared.packageName,
			}),
		)
		checkRepo = existing?.kodyId
		const checks = await step('run publish checks', async () => {
			await progress({
				phase: 'checks',
				message: `Running publish checks on ${prepared.fileCount} ${prepared.fileCount === 1 ? 'file' : 'files'}.`,
			})

			const result = await bindPublishHeavyWork({
				runner: workRunner,
				build: { id: input.workflowId, checkRepo },
				stagingKey: prepared.stagingKey,
				userId,
			}).runChecks({
				mode: 'authoring',
				manifestPath: 'package.json',
				sourceRoot: '',
				baseUrl: params.base_url,
				expectedPackageScope: params.owner_scope,
				...(prepared.externalAssetDirectory
					? { externalAssetDirectory: prepared.externalAssetDirectory }
					: {}),
				...(existing ? { sourceId: existing.source.id } : {}),
				...(prepared.artifactStagingKey || skipArtifactBuild
					? { deferBundleCheckToRebuild: true }
					: {}),
				...(skipArtifactBuild ? { typecheckRanOffWorker: true } : {}),
			})
			const completed = result.results.filter((check) => {
				const outcome = checkCoverage(check)
				return outcome === 'failed' || outcome === 'passed'
			})
			if (completed.length)
				await progress({
					phase: 'checks_summary',
					message: `${completed.filter((check) => check.ok).length} of ${completed.length} package checks passed.`,
				})
			return { ok: result.ok, results: result.results }
		})
		const results = [...checks.results]
		let ok = checks.ok
		const deferredIndex = results.findIndex(
			(result) =>
				result.kind === 'bundle' &&
				result.message === deferredBundleCheckMessage,
		)
		if (deferredIndex !== -1 && skipArtifactBuild) {
			results[deferredIndex] = {
				kind: 'bundle',
				ok: true,
				message:
					'Skipped cloud artifact rebuild (offloaded build). Publishing with `--build local` or `--build context` uploads the built artifacts and Kody serves them without rebuilding in cloud.',
			}
		} else if (
			ok &&
			deferredIndex !== -1 &&
			artifactRunner &&
			prepared.artifactStagingKey &&
			prepared.manifestContent !== null
		) {
			const artifactStagingKey = prepared.artifactStagingKey
			const manifestContent = prepared.manifestContent
			await progress({
				phase: existing ? 'artifact_reuse_scan' : 'artifact_build',
				message: existing
					? 'Finding artifacts unchanged since the published commit.'
					: 'Building runtime artifacts.',
			})
			const built = await step('build runtime artifacts', async () => {
				const { targets } = (
					await import('#worker/run-records/build-progress.ts')
				).buildCheckReporter(env, userId, { id: input.workflowId })
				return runPackageCheckArtifactBuild({
					runner: artifactRunner,
					stagingKey: artifactStagingKey,
					manifestContent,
					userId,
					baseUrl: params.base_url,
					expectedPackageScope: params.owner_scope,
					...(prepared.externalAssetDirectory
						? { externalAssetDirectory: prepared.externalAssetDirectory }
						: {}),
					...(existing
						? {
								rootPackageId: existing.packageId,
								reuseSource: existing.source,
							}
						: {}),
					onTargets: async (chunk, outcome) => {
						input.waitUntil(targets(chunk, outcome))
					},
					onChunkDone: ({ done, total }) =>
						input.waitUntil(
							progress({
								phase: 'artifact_build',
								message: `Built ${done} of ${total} artifact chunks.`,
								done,
								total,
							}),
						),
				})
			})
			results[deferredIndex] = built
			if (!built.ok) ok = false
		}
		// Kody infrastructure failures are not package diagnostics: throw so
		// the run errors instead of reading as checks the author must fix.
		const checksError = ok ? null : createRepoChecksError(results)
		if (checksError instanceof RepoChecksPlatformError) throw checksError
		const notices = await step('collect notices', async () => {
			await progress({ phase: 'finish', message: 'Collecting notices.' })

			const unmappable = existing
				? knownUnmappableCredentials(
						await loadOnePackageUnmappableCredentials({
							env,
							orgId: userId,
							packageId: existing.packageId,
							request: input.request,
						}),
					)
				: []
			return existing && unmappable.length > 0
				? [
						unmappableCredentialOwnerNotice({
							packageLabel: `Package "${existing.name}"`,
							credentials: unmappable,
						}),
					]
				: []
		})
		return await finish({
			ok,
			package_name: prepared.packageName,
			notices,
			checks: results.map((result) => ({
				kind: result.kind,
				ok: result.ok,
				message: result.message,
			})),
		})
	} finally {
		// Best effort: staged trees also expire through their KV TTL.
		await workRunner
			.discard(prepared.stagingKey)
			.catch((error: unknown) =>
				reportHandledError('run-package-check-discard-work', error),
			)
		if (artifactRunner && prepared.artifactStagingKey) {
			await artifactRunner
				.discard(prepared.artifactStagingKey)
				.catch((error: unknown) =>
					reportHandledError('run-package-check-discard-artifact', error),
				)
		}
	}
}
