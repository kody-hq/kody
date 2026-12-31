import {
	buildConsoleReporter,
	reportBuildUpload,
	waitForProviderUpload,
} from '#worker/run-records/build-progress.ts'
import {
	createExecutionSecretRedactor,
	trackSecretValueForms,
} from '#worker/secrets/execution-secret-redactor.ts'
import { sqlSourcesOf } from '@kody-internal/shared/state-machine.ts'
import { publishBuildState } from './publish-build-state.ts'
import { readBuildOffer, type BuildCandidate } from './suitability.ts'
import type { BuildRequestV1 } from '@kody-internal/shared/build-contract.ts'
import { deployedPublishBuilderDigest } from './builder-artifact.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { publishBuilderVersion } from '@kody-internal/shared/execution-context-protocol/frames.ts'
import { authorize, packageResource } from '#worker/authorization/authorize.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { inheritRequest } from '#worker/request-context/request-context.ts'
import { runSavedPackageModuleOnce } from '#worker/package-invocations/module-execution.ts'
import { createPublishBuild, getPublishBuild } from './store.ts'
import {
	builderExport,
	canBuildExport,
	loadBuildProvider,
	resolveBuildBindings,
} from './provider-binding.ts'

const providerRejectGuard = sqlSourcesOf(publishBuildState, 'REJECT', [
	'uploading',
	'sealed',
])

// Called inside the non-retrying publish workflow step. Only the sealed ID
// leaves the step. The provider needs its own checkout of the source commit.
export async function dispatchProvider(input: {
	env: Env
	request: RequestContext
	baseUrl: string
	packageId: string
	packageName: string
	sourceId: string
	buildRequest: BuildRequestV1
	buildWorkflowId?: string
	commit: string
}) {
	const { env, request, packageId, commit } = input
	const db = env.APP_DB
	const orgId = request.org.id
	if (!request.actor) return null
	const bindings = await resolveBuildBindings(db, orgId, packageId)
	const task = {
		version: input.buildRequest.version,
		packageId,
		packageName: input.packageName,
		orgId,
		org: request.org.slug,
		commit,
		assetDirectory: input.buildRequest.assetDirectory,
	}
	for (const binding of bindings) {
		if (binding.provider_package_id === packageId) continue
		const provider = await loadBuildProvider(
			env,
			input.baseUrl,
			orgId,
			binding.provider_package_id,
		)
		if (
			provider.version !== input.buildRequest.version ||
			provider.provider !== binding.provider_id ||
			provider.commit !== binding.provider_commit
		)
			throw new McpCallerError(
				'The provider changed. Ask an owner to review and bind the new commit.',
			)
		if (!provider.canProbe && !task.assetDirectory) continue
		await authorize(
			{ env, request },
			'package:execute',
			packageResource(provider.savedPackage),
		)
		// A provider receives an upload ticket as an argument. Redact it in
		// addition to the execution's tracked credentials before streaming.
		const redactor = createExecutionSecretRedactor()
		const report = input.buildWorkflowId
			? buildConsoleReporter(env, orgId, input.buildWorkflowId)
			: undefined
		const invoke = (
			name: string,
			params: Record<string, unknown>,
			timeout: number,
		) =>
			runSavedPackageModuleOnce({
				env,
				baseUrl: input.baseUrl,
				actor: {
					orgId,
					sourceId: 'internal:build-provider',
					request: inheritRequest(request),
				},
				savedPackage: provider.savedPackage,
				invocationName: name,
				moduleSelector: { kind: 'export', exportName: name },
				sourceRevision: { pinnedCommit: binding.provider_commit },
				params,
				idempotencyKey: null,
				invocationId: null,
				source: 'build-provider',
				topic: null,
				notFoundCode: 'export_not_found',
				executorTimeoutMs: timeout,
				...(report
					? {
							onConsole: (lines: Array<string>) =>
								report(lines.map((line) => redactor.redactLogMessage(line))),
						}
					: {}),
				signal: AbortSignal.timeout(timeout),
			})

		const candidate: BuildCandidate<typeof task> = {
			async canBuild(context) {
				// Original v1 packages only handle generated assets.
				if (!provider.canProbe) return Boolean(context.assetDirectory)
				const answer = await invoke(canBuildExport, context, 5000)
				if (answer.kind !== 'completed')
					throw new McpCallerError(
						'The approved provider could not check build suitability.',
					)
				return readBuildOffer(answer.result)
			},
		}
		const stillApproved = async () => {
			const current = await resolveBuildBindings(db, orgId, packageId)
			return current.some(
				(row) =>
					row.approval_id === binding.approval_id &&
					row.provider_package_id === binding.provider_package_id &&
					row.provider_commit === binding.provider_commit,
			)
		}
		const offer = await candidate.canBuild(task)
		if (provider.canProbe) {
			const current = await resolveBuildBindings(db, orgId, packageId)
			if (
				current.length !== bindings.length ||
				current.some(
					(row, index) => row.approval_id !== bindings[index]?.approval_id,
				)
			)
				throw new McpCallerError(
					'Build provider approval changed during selection.',
				)
		}
		if (!(typeof offer === 'boolean' ? offer : offer.suitable)) continue
		if (provider.canProbe) {
			await authorize(
				{ env, request },
				'package:execute',
				packageResource(provider.savedPackage),
			)
		}
		const created = await createPublishBuild({
			db,
			packageId,
			sourceId: input.sourceId,
			ownerUserId: orgId,
			requesterUserId: request.actor.userId,
			orgId,
			commit,
			origin: 'provider',
			contextName: binding.provider_id,
			contextId: binding.provider_package_id,
		})
		const { buildId } = created
		const stream =
			input.buildWorkflowId &&
			(await reportBuildUpload(env, orgId, {
				type: 'provider',
				id: buildId,
				workflowId: input.buildWorkflowId,
				packageId,
				sourceId: input.sourceId,
				commit,
			}))
		if (report) trackSecretValueForms(redactor.track, created.ticket)
		try {
			const outcome = await invoke(
				builderExport,
				{
					...created,
					...(stream ? { streamOutput: true } : {}),
					builderDigest: deployedPublishBuilderDigest(),
					packageId,
					packageName: input.packageName,
					commit,
					assetDirectory: input.buildRequest.assetDirectory,
					buildRequest: input.buildRequest,
					builderVersion: publishBuilderVersion,
				},
				30000,
			)
			if (
				outcome.kind !== 'completed' ||
				!outcome.result ||
				typeof outcome.result !== 'object' ||
				!('accepted' in outcome.result) ||
				outcome.result.accepted !== true
			)
				throw new McpCallerError(
					'The approved provider did not accept the build.',
				)
			const deadline = Date.now() + 10 * 60 * 1000
			let listening = !!stream
			while (Date.now() < deadline) {
				const row = await getPublishBuild(db, buildId)
				if (row?.status === 'sealed') {
					if (!(await stillApproved()))
						throw new McpCallerError(
							'Build provider approval changed during the build.',
						)
					const release = await db
						.prepare(
							"UPDATE publish_builds SET provider_release_id=? WHERE id=? AND origin='provider' AND status='sealed' AND provider_release_id IS NULL",
						)
						.bind(binding.approval_id, buildId)
						.run()
					if (release.meta.changes !== 1)
						throw new McpCallerError('Could not release this provider build.')
					return { kind: 'provider' as const, buildId }
				}
				if (row?.status !== 'uploading') break
				if (listening)
					listening = await waitForProviderUpload(env, orgId, buildId)
				else await new Promise((resolve) => setTimeout(resolve, 5000))
			}
			throw new McpCallerError(
				'The provider did not finish uploading within ten minutes.',
			)
		} catch (error) {
			// A revoked/failed dispatch must not leave a usable upload or publish ID.
			await db
				.prepare(
					`UPDATE publish_builds SET status='rejected', expires_at=? WHERE id=? AND status IN ${providerRejectGuard}`,
				)
				.bind(new Date().toISOString(), buildId)
				.run()
			throw error
		} finally {
			if (stream)
				await reportBuildUpload(env, orgId, {
					type: 'provider_done',
					id: buildId,
				})
		}
	}
	return null
}
