import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { RuntimePreviewDispatchResult } from '@kody-internal/shared/runtime-worker.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { getCanonicalAppBaseUrl } from '#worker/app-base-url.ts'
import { authorizePackageWrite } from '#worker/authorization/authorize.ts'
import { deferWork } from '#worker/deferred-work.ts'
import {
	ApiError,
	apiErrorCodes,
	invalidRequest,
	notFound,
} from '#worker/open-api/errors.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	buildPackageAppWorker,
	createPackageAppCallerContext,
} from '#worker/package-runtime/package-app.ts'
import {
	getRuntimeWorkerService,
	hasLocalPackageAppRuntimeBridge,
} from '#worker/runtime-worker-service.ts'
import { loadPackagePreviewArtifact } from './artifact.ts'
import {
	planPreviewDispatch,
	type PreviewDispatchInput,
} from './dispatch-plan.ts'
import { loadPreviewMember, packagePreviewOrigin } from './origin.ts'
import { getActivePackagePreview, recordPreviewRun } from './repo.ts'
import { endPackageAppVisit } from '#worker/package-runtime/package-app-visit-ticket.ts'

function previewDispatchFailure(runId: string): RuntimePreviewDispatchResult {
	return { status: 'error', run_id: runId }
}

export async function dispatchPackagePreviewOnRuntime(
	env: Env,
	{
		dispatch,
		caller,
	}: { dispatch: PreviewDispatchInput; caller: RequestContext },
): Promise<RuntimePreviewDispatchResult> {
	const row = await getActivePackagePreview({ db: env.APP_DB, id: dispatch.id })
	const userId = caller.org.id
	if (
		!row?.artifact_digest ||
		row.org_id !== userId ||
		!caller.actor ||
		!caller.membership
	)
		throw notFound('Preview not found.')
	await authorizePackageWrite(
		{ env, request: caller },
		{ id: row.source_package_id, userId },
	)
	const [visitor, sealed, savedPackage] = await Promise.all([
		loadPreviewMember({
			env,
			orgId: userId,
			stableUserId: caller.actor.userId,
			issuedAt: Date.now(),
		}),
		loadPackagePreviewArtifact({ env, id: row.id }),
		getSavedPackageById(env.APP_DB, {
			userId,
			packageId: row.source_package_id,
		}),
	])
	if (
		!visitor ||
		sealed?.row.artifact_digest !== row.artifact_digest ||
		savedPackage?.sourceId !== row.source_id
	)
		throw notFound('Preview not found.')
	const { path, params } = planPreviewDispatch(
		dispatch,
		sealed.preview.manifest,
		sealed.sourceFiles,
	)
	if (!sealed.preview.dispatch)
		throw invalidRequest('Update this preview to seal its dispatch handlers.')
	if (dispatch.dryRun)
		return {
			status: 'dry_run',
			handler: path,
			artifact_digest: row.artifact_digest,
		}
	const runId = crypto.randomUUID()
	const execute = async (): Promise<RuntimePreviewDispatchResult> => {
		let visitNonce: string | null = null
		try {
			const baseUrl = getCanonicalAppBaseUrl({ env })
			const worker = await buildPackageAppWorker({
				env,
				baseUrl,
				userId,
				savedPackage: {
					...savedPackage,
					publishedCommit: row.source_commit,
					manifestPath: 'package.json',
					sourceRoot: '',
				},
				preview: sealed.preview,
				runtime: {
					hostedOrigin: packagePreviewOrigin(env, row.id) ?? undefined,
					mount: 'custom-hostname',
					callerContext: await createPackageAppCallerContext({
						baseUrl,
						owner: { userId, username: caller.org.slug ?? '', email: '' },
						visitor,
						packageId: savedPackage.id,
					}),
				},
			})
			visitNonce = worker.visit.nonce
			const entrypoint = worker.stub.getEntrypoint(
				worker.entrypointName,
			) as unknown as {
				invokePreview(input: {
					path: string
					params: unknown
					runId: string
					surface: string
					visitTicket: string | null
				}): Promise<{ status: 'success' | 'error'; result?: string }>
			}
			const output = await withDeadline(
				{
					label: 'package_preview.invoke',
					timeoutMs: outboundTimeoutMs.http,
				},
				() =>
					entrypoint.invokePreview({
						path,
						params,
						runId,
						surface: dispatch.surface,
						visitTicket: worker.visit.ticket,
					}),
			)
			return {
				status: output.status,
				run_id: runId,
				...(output.result !== undefined && {
					result: JSON.parse(output.result) as unknown,
				}),
			}
		} catch {
			await recordPreviewRun({
				db: env.APP_DB,
				id: row.id,
				artifactDigest: sealed.preview.artifactDigest,
				runId,
				surface: dispatch.surface,
				status: 'error',
				logs: [
					{
						level: 'error',
						message: 'Preview runtime did not complete the invocation.',
					},
				],
			})
			return previewDispatchFailure(runId)
		} finally {
			if (visitNonce) await endPackageAppVisit(env.APP_DB, visitNonce)
		}
	}
	if (!dispatch.noWait) return execute()
	void deferWork('package-preview-dispatch-failed', execute)
	return { status: 'accepted', run_id: runId }
}

export async function dispatchPackagePreview(
	env: Env,
	caller: RequestContext | null,
	dispatch: PreviewDispatchInput,
) {
	if (!caller?.actor || !caller.membership) throw notFound('Preview not found.')
	if (hasLocalPackageAppRuntimeBridge())
		return dispatchPackagePreviewOnRuntime(env, { dispatch, caller })
	const runtime = getRuntimeWorkerService(env)
	if (!runtime) throw notFound('Preview runtime is unavailable.')
	const result = await withDeadline(
		{ label: 'package_preview.dispatch', timeoutMs: outboundTimeoutMs.http },
		() => runtime.dispatchPackagePreview({ dispatch, caller }),
	)
	if ('result' in result) return result.result
	const code =
		apiErrorCodes.find((code) => code === result.error.code) ?? 'internal_error'
	throw new ApiError({ ...result.error, code })
}
