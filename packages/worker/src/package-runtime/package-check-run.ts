// effect-edge: workflow step callbacks and artifact-build progress callbacks must return Promises
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { durableObject, r2 } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	knownUnmappableCredentials,
	loadOnePackageUnmappableCredentials,
	unmappableCredentialOwnerNotice,
} from '#worker/credentials/package-unmappable-credentials.ts'
import { findPackageJobIntervalFloorViolation } from '#worker/jobs/package-job-interval-floor.ts'
import { resolveOwnedPackageSource } from '#mcp/capabilities/packages/resolve-package-source.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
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

export {
	durablePackageCheckWorkflowCode,
	packageCheckWorkflowName,
} from './package-check-run.constants.ts'

type CheckResult = RepoCheckRunResult['results'][number]

/** The full check answer, stored in R2 under the run id. */
export type PackageCheckRunResult = {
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
	owner_email: string | null
	base_url: string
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
	const email = params?.['owner_email']
	return {
		upload_id: read('upload_id'),
		owner_scope: read('owner_scope'),
		owner_email: typeof email === 'string' && email ? email : null,
		base_url: read('base_url'),
	}
}

type StepRunner = <T>(name: string, run: () => Promise<T>) => Promise<T>

type PackageCheckPrepareStub = {
	runIsolatedPackageCheckPrepare(
		request: PackageCheckPrepareRequest,
	): Promise<PackageCheckPrepareResult>
}

type ExistingPackage = {
	packageId: string
	name: string
	source: Pick<EntitySourceRow, 'id' | 'manifest_path' | 'source_root'>
}

const findExistingPackage = Effect.fnUntraced(function* (input: {
	env: Env
	userId: OwnerId
	ownerScope: string
	packageName: string | null
}): Effect.fn.Return<ExistingPackage | null, unknown> {
	if (!input.packageName) return null
	const packageName = input.packageName
	return yield* Effect.gen(function* () {
		const existing = yield* legacy('resolveOwnedPackageSource', () =>
			resolveOwnedPackageSource({
				db: input.env.APP_DB,
				userId: input.userId,
				ownerScope: input.ownerScope,
				args: { kody_id: getPackageNameLeaf(packageName) },
			}),
		)
		return {
			packageId: existing.packageId,
			name: existing.name,
			source: {
				id: existing.source.id,
				manifest_path: existing.source.manifest_path,
				source_root: existing.source.source_root,
			},
		}
	}).pipe(Effect.catchCause(() => Effect.succeed(null)))
})

const findJobIntervalFloorViolation = Effect.fnUntraced(function* (input: {
	env: Env
	userId: OwnerId
	params: PackageCheckRunParams
	manifestContent: string | null
	sourceId?: string
}) {
	if (input.manifestContent === null) return null
	const manifestContent = input.manifestContent
	const parsedJobs = Option.liftThrowable(
		() =>
			parseAuthoredPackageJson({
				content: manifestContent,
				expectedPackageScope: input.params.owner_scope,
			}).kody.jobs,
	)()
	// The manifest check reports the parse error.
	if (Option.isNone(parsedJobs)) return null
	const jobs = parsedJobs.value
	if (!jobs) return null
	return yield* legacy('findPackageJobIntervalFloorViolation', () =>
		findPackageJobIntervalFloorViolation({
			env: input.env,
			userId: input.userId,
			email: input.params.owner_email,
			...(input.sourceId ? { sourceId: input.sourceId } : {}),
			jobs,
		}),
	)
})

/**
 * A durable `packageCheck` run: what a git-push publish does after its clone,
 * saving nothing. Each phase is its own durable step and the heavy ones run in
 * throwaway `REPO_SESSION` isolates through the same publish work runner a
 * publish uses, so this isolate never holds the package tree. The full result
 * goes to R2 under the run id; the returned summary is all the workflow keeps.
 */
export const runPackageCheckWorkflow = Effect.fn(
	'package-check-run.runPackageCheckWorkflow',
)(function* (input: {
	env: Env
	userId: OwnerId
	workflowId: string
	params: PackageCheckRunParams
	/** Caller the run acts as, for the unmappable-credentials notice. */
	request: RequestContext | null
	step: StepRunner
	reportProgress: (progress: WorkflowProjectionProgress) => Promise<void>
}): Effect.fn.Return<PackageCheckRunSummary, unknown> {
	const { env, userId, params, step } = input
	const bucket = env.REPO_SESSION_BLOBS
	const uploadKey = packageCheckUploadKey(userId, params.upload_id)
	const workRunner = createIsolatedPublishWorkRunner(env)
	if (!workRunner) {
		return yield* Effect.fail(
			new Error(
				'packageCheck needs the REPO_SESSION and BUNDLE_ARTIFACTS_KV bindings.',
			),
		)
	}
	const runStep = <A>(name: string, run: Effect.Effect<A, unknown>) =>
		legacy(`step.${name}`, () => step(name, () => runEdge(run)))
	const artifactRunner = createIsolatedArtifactRebuildRunner(env)
	const progress = (value: WorkflowProjectionProgress) =>
		// Progress is advisory; a failed write must not fail the check.
		legacy('reportProgress', () => input.reportProgress(value)).pipe(
			Effect.catch(() => Effect.void),
		)
	const finish = (result: Omit<PackageCheckRunResult, 'kind'>) =>
		runStep(
			'store check result',
			Effect.gen(function* () {
				yield* r2('repo_session_blobs.put_package_check_result', () =>
					bucket.put(
						packageRunResultKey(userId, input.workflowId),
						JSON.stringify({
							kind: 'packageCheck',
							...result,
						} satisfies PackageCheckRunResult),
						{ httpMetadata: { contentType: 'application/json' } },
					),
				)
				yield* r2('repo_session_blobs.delete_package_check_upload', () =>
					bucket.delete(uploadKey),
				)
				return {
					ok: result.ok,
					package_name: result.package_name,
					failed_checks: result.checks.filter((check) => !check.ok).length,
				}
			}),
		)

	yield* progress({ phase: 'prepare', message: 'Reading the uploaded tree.' })
	const prepared = yield* runStep(
		'prepare uploaded tree',
		Effect.gen(function* () {
			const stub = env.REPO_SESSION.get(
				env.REPO_SESSION.idFromName(
					`package-check-prepare-${userId}-${crypto.randomUUID()}`,
				),
			) as unknown as PackageCheckPrepareStub
			return yield* durableObject(
				'repo_session.run_isolated_package_check_prepare',
				() =>
					stub.runIsolatedPackageCheckPrepare({
						userId,
						uploadId: params.upload_id,
					}),
			)
		}),
	)
	if (!prepared.ok) {
		return yield* finish({
			ok: false,
			package_name: prepared.packageName,
			notices: [],
			checks: [{ kind: 'manifest', ok: false, message: prepared.message }],
		})
	}
	const discardStaged = Effect.gen(function* () {
		// Best effort: staged trees also expire through their KV TTL.
		yield* legacy('workRunner.discard', () =>
			workRunner.discard(prepared.stagingKey),
		).pipe(Effect.catch(() => Effect.void))
		if (artifactRunner && prepared.artifactStagingKey) {
			const artifactStagingKey = prepared.artifactStagingKey
			yield* legacy('artifactRunner.discard', () =>
				artifactRunner.discard(artifactStagingKey),
			).pipe(Effect.catch(() => Effect.void))
		}
	})
	return yield* Effect.gen(function* () {
		const existing = yield* runStep(
			'resolve existing package',
			findExistingPackage({
				env,
				userId,
				ownerScope: params.owner_scope,
				packageName: prepared.packageName,
			}),
		)
		yield* progress({
			phase: 'checks',
			message: `Running publish checks on ${prepared.fileCount} files.`,
		})
		const checks = yield* runStep(
			'run publish checks',
			Effect.gen(function* () {
				const result = yield* legacy('bindPublishHeavyWork.runChecks', () =>
					bindPublishHeavyWork({
						runner: workRunner,
						stagingKey: prepared.stagingKey,
						userId,
					}).runChecks({
						mode: 'authoring',
						manifestPath: 'package.json',
						sourceRoot: '',
						baseUrl: params.base_url,
						expectedPackageScope: params.owner_scope,
						...(existing ? { sourceId: existing.source.id } : {}),
						...(prepared.artifactStagingKey
							? { deferBundleCheckToRebuild: true }
							: {}),
					}),
				)
				return { ok: result.ok, results: result.results }
			}),
		)
		const results = [...checks.results]
		let ok = checks.ok
		const deferredIndex = results.findIndex(
			(result) =>
				result.kind === 'bundle' &&
				result.message === deferredBundleCheckMessage,
		)
		if (
			ok &&
			deferredIndex !== -1 &&
			artifactRunner &&
			prepared.artifactStagingKey &&
			prepared.manifestContent !== null
		) {
			const artifactStagingKey = prepared.artifactStagingKey
			const manifestContent = prepared.manifestContent
			yield* progress({
				phase: existing ? 'artifact_reuse_scan' : 'artifact_build',
				message: existing
					? 'Finding artifacts unchanged since the published commit.'
					: 'Building runtime artifacts.',
			})
			const built = yield* runStep(
				'build runtime artifacts',
				legacy('runPackageCheckArtifactBuild', () =>
					runPackageCheckArtifactBuild({
						runner: artifactRunner,
						stagingKey: artifactStagingKey,
						manifestContent,
						userId,
						baseUrl: params.base_url,
						expectedPackageScope: params.owner_scope,
						...(existing
							? {
									rootPackageId: existing.packageId,
									reuseSource: existing.source,
								}
							: {}),
						onChunkDone: ({ done, total }) =>
							runEdge(
								progress({
									phase: 'artifact_build',
									message: `Built ${done} of ${total} artifact chunks.`,
									done,
									total,
								}),
							),
					}),
				),
			)
			results[deferredIndex] = built
			if (!built.ok) ok = false
		}
		// Kody infrastructure failures are not package diagnostics: throw so
		// the run errors instead of reading as checks the author must fix.
		const checksError = ok ? null : createRepoChecksError(results)
		if (checksError instanceof RepoChecksPlatformError) {
			return yield* Effect.fail(checksError)
		}
		yield* progress({ phase: 'finish', message: 'Collecting notices.' })
		const wrapUp = yield* runStep(
			'job floor and notices',
			Effect.gen(function* () {
				// Publish refuses these only after its checks, when it syncs jobs.
				const jobFloorMessage = yield* findJobIntervalFloorViolation({
					env,
					userId,
					params,
					manifestContent: prepared.manifestContent,
					...(existing ? { sourceId: existing.source.id } : {}),
				})
				const unmappable = existing
					? knownUnmappableCredentials(
							yield* legacy('loadOnePackageUnmappableCredentials', () =>
								loadOnePackageUnmappableCredentials({
									env,
									orgId: userId,
									packageId: existing.packageId,
									request: input.request,
								}),
							),
						)
					: []
				return {
					jobFloorMessage,
					notices:
						existing && unmappable.length > 0
							? [
									unmappableCredentialOwnerNotice({
										packageLabel: `Package "${existing.name}"`,
										credentials: unmappable,
									}),
								]
							: [],
				}
			}),
		)
		if (wrapUp.jobFloorMessage) {
			results.push({
				kind: 'manifest',
				ok: false,
				message: wrapUp.jobFloorMessage,
			})
			ok = false
		}
		return yield* finish({
			ok,
			package_name: prepared.packageName,
			notices: wrapUp.notices,
			checks: results.map((result) => ({
				kind: result.kind,
				ok: result.ok,
				message: result.message,
			})),
		})
	}).pipe(Effect.ensuring(discardStaged))
})
