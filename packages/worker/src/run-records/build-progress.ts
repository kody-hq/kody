import type { BuildUploadProgress } from '@kody-internal/shared/execution-context-protocol/frames.ts'
import { maxGeneratedAssets } from '@kody-internal/shared/publish-assets.ts'
import { publishOffloadLimits } from '#worker/publish-offload/policy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import {
	runLogRpc,
	setWorkflowProjectionProgress,
	splitLeveledLogMessage,
} from './service.ts'
import {
	buildOutputBatchSize,
	type BuildOutput,
	type CheckBatch,
} from './build-output.ts'
import type { BuildUploadChange } from './build-uploads.ts'
import type { ArtifactChunkObserver } from '#worker/repo/isolated-artifact-rebuild.ts'
import type { RepoCheckStep } from '#worker/repo/isolated-runner-limit-message.ts'

/** Passed only between trusted workflow and repo workers, never tool input. */
export type BuildCheckContext = {
	id: string
	checkRepo?: string
	rerunOf?: string
	gitRef?: string
}

export async function reportBuildUpload(
	env: Env,
	userId: OwnerId,
	change: BuildUploadChange,
) {
	if (!env.RUN_LOG) return false
	try {
		return await withDeadline(
			{ label: 'run_log.update_build_upload', timeoutMs: 2000 },
			() => runLogRpc({ env, userId }).updateBuildUpload(change),
		)
	} catch (error) {
		reportHandledError('build-upload', error)
		return false
	}
}

// Sealing the upload wakes a pending provider check. The caller still
// re-reads and authorizes the D1 record before accepting the upload.
export async function waitForProviderUpload(
	env: Env,
	userId: OwnerId,
	id: string,
) {
	try {
		return await withDeadline(
			{ label: 'run_log.wait_for_provider_upload', timeoutMs: 6000 },
			() => runLogRpc({ env, userId }).waitForProviderUpload({ id }),
		)
	} catch (error) {
		reportHandledError('build-upload-wait', error)
		return false
	}
}

// The host supplies the destination, never the sandbox. The final attempt
// still records its normal run logs if live delivery fails.
async function reportBuildOutput(
	env: Env,
	userId: OwnerId,
	id: string,
	entries: Array<BuildOutput>,
	offset?: number,
	upload?: BuildUploadProgress,
): Promise<boolean> {
	if (!entries.length) return true
	if (!env.RUN_LOG) return false
	try {
		const rpc = runLogRpc({ env, userId })
		// A reconnect can replay the whole transcript. Give the entire
		// delivery one deadline instead of stalling once per batch.
		await withDeadline(
			{ label: 'run_log.append_build_output', timeoutMs: 2000 },
			async (signal) => {
				for (let i = 0; i < entries.length; i += buildOutputBatchSize) {
					signal.throwIfAborted()
					await rpc.appendBuildOutput({
						id,
						entries: entries.slice(i, i + buildOutputBatchSize),
						...(upload && entries.length === 1 ? { upload } : {}),
						...(offset == null ? {} : { offset: offset + i }),
					})
				}
			},
		)
		return true
	} catch (error) {
		reportHandledError('build-output', error)
		return false
	}
}

// Both transport paths can carry counts. Copy only validated numbers
// into the public timeline, never text from a console or a request body.
function uploadProgress(value: unknown): BuildUploadProgress | undefined {
	if (!value || typeof value !== 'object') return
	const { done, total, unit } = value as Partial<BuildUploadProgress>
	if (
		typeof done === 'number' &&
		Number.isSafeInteger(done) &&
		done >= 0 &&
		typeof total === 'number' &&
		Number.isSafeInteger(total) &&
		total >= done &&
		(unit === undefined || unit === 'asset') &&
		total <=
			(unit === 'asset'
				? maxGeneratedAssets
				: publishOffloadLimits.maxBlobsPerBuild)
	)
		return unit === 'asset' ? { done, total, unit } : { done, total }
}

export function reportBuilderOutput(
	env: Env,
	userId: OwnerId,
	id: string,
	lines: Array<string>,
	options: { offset?: number; upload?: unknown; attemptId?: string } = {},
) {
	const { offset, upload, attemptId } = options
	return reportBuildOutput(
		env,
		userId,
		id,
		lines.map((line) => ({
			...splitLeveledLogMessage(line),
			source: attemptId ? 'executor' : 'builder',
			...(attemptId ? { attemptId } : {}),
		})),
		offset,
		uploadProgress(upload),
	)
}

export function buildConsoleReporter(
	env: Env,
	userId: OwnerId,
	id: string,
	attemptId?: string,
) {
	// The sandbox already retains its normal console buffer. Stop forwarding
	// this attempt if the observer stalls so a burst cannot stall the build.
	let available = true
	return async (lines: Array<string>) => {
		if (available)
			available = await reportBuilderOutput(env, userId, id, lines, {
				attemptId,
			})
	}
}

export type CheckTask = 'typecheck' | 'bundle' | 'imports'
export type CheckTaskStatus = 'started' | 'passed' | 'failed'

const taskLabels: Record<CheckTask, string> = {
	typecheck: 'Typecheck',
	bundle: 'Bundle check',
	imports: 'Import check',
}

// Progress is observational. Only fixed step names and outcomes belong in
// history. Source, diagnostic text and credentials stay out of these events.
export function buildCheckReporter(
	env: Env,
	userId: OwnerId,
	build: BuildCheckContext,
) {
	const { id, ...context } = build
	const reported = new Map<string, string>()
	const targets: ArtifactChunkObserver = async (chunk, outcome) => {
		// Retain the target and executor message, never KV keys, staged
		// bundles, dependency credentials or an internal exception.
		const results = outcome?.results?.length
			? outcome.results
			: chunk.map((target) => ({
					target,
					ok: outcome?.ok ?? false,
					message:
						outcome?.message ??
						'The artifact worker stopped before returning a result.',
				}))
		await reportBuildOutput(
			env,
			userId,
			id,
			results.map(({ target, message, ok }) => ({
				source: 'artifact',
				level: ok ? 'info' : 'error',
				message: target.entryPoint + ' (' + target.bundleKind + ')  ' + message,
			})),
		)
	}
	const report = (
		phase: string,
		message: string,
		counts?: { done: number; total: number },
	) =>
		setWorkflowProjectionProgress({
			env,
			userId,
			id,
			progress: { ...context, ...counts, phase, message },
		})
			.then(() => {})
			.catch((error: unknown) =>
				reportHandledError('repo-check-progress', error),
			)
	return {
		targets,
		async batch(batch: CheckBatch, result: { ok: boolean; message: string }) {
			// A compiler may finish one batch while the rest are still
			// running. Only the aggregate result counts as a finished check.
			await reportBuildOutput(env, userId, id, [
				{
					source: 'check',
					batch,
					level: result.ok ? 'info' : 'error',
					message: result.message,
				},
			])
		},
		async results(
			results: ReadonlyArray<{ kind: string; message: string; ok: boolean }>,
		) {
			// Checks also return their ordered summary on early exit. Keep only
			// newly finished checks or a more complete final diagnostic.
			const entries: Array<BuildOutput> = []
			for (const { kind, message, ok } of results) {
				const key = String(ok) + message
				if (reported.get(kind) === key) continue
				reported.set(kind, key)
				entries.push({
					source: 'check',
					check: { kind, ok },
					level: ok ? 'info' : 'error',
					message,
				})
			}
			await reportBuildOutput(env, userId, id, entries)
		},
		artifacts(done: number, total: number) {
			return report(
				'artifact_build',
				total
					? done + ' of ' + total + ' artifact targets ready.'
					: 'No artifacts to build.',
				{ done, total },
			)
		},
		async publish() {
			await report('publish', 'Checks passed. Preparing the release.')
		},
		async step(step: RepoCheckStep) {
			if (step === 'source-walk')
				await report('source', 'Reading repository files.')
			if (step === 'package-checks')
				await report(
					'metadata',
					'Checking package metadata, documentation and permissions.',
				)
			if (step === 'lint')
				await report('dependencies', 'Checking dependencies and lint rules.')
		},
		task(task: CheckTask, status: CheckTaskStatus) {
			return report(
				'checks_' + task + '_' + status,
				taskLabels[task] + ' ' + status + '.',
			)
		},
	}
}
