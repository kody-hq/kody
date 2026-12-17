import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { deployedPublishBuilderDigest } from './builder-artifact.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { publishBuilderVersion } from '@kody-internal/shared/execution-context-protocol/frames.ts'
import { authorize, packageResource } from '#worker/authorization/authorize.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { readArtifactFileAtCommit } from '#worker/repo/artifact-file.ts'
import { inheritRequest } from '#worker/request-context/request-context.ts'
import { runSavedPackageModuleOnce } from '#worker/package-invocations/module-execution.ts'
import { createPublishBuild, getPublishBuild } from './store.ts'
import { createPublishBuildPlan } from './build-plan.ts'
import {
	builderExport,
	loadBuildProvider,
	resolveBuildBinding,
} from './provider-binding.ts'
import { isPublishOffloadEnabledFor } from './flag.ts'
import { parsePublishBinding } from './publish-routing.ts'

// Called inside the non-retrying publish workflow step. Only the sealed ID
// leaves the step. The provider needs its own checkout of the source commit.
export async function dispatchProvider(input: {
	env: Env
	request: RequestContext
	baseUrl: string
	packageId: string
	packageName: string
	sourceId: string
	repoId: string
	commit: string
}) {
	const { env, request, packageId, commit } = input
	const db = env.APP_DB
	const orgId = request.org.id
	if (!request.actor) return null
	const binding = await resolveBuildBinding(db, orgId, packageId)
	if (!binding || binding.provider_package_id === packageId) return null
	const bytes = await withDeadline(
		{
			label: 'artifacts.read_publish_manifest',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			readArtifactFileAtCommit({
				env,
				repoId: input.repoId,
				commit,
				filePath: 'package.json',
			}),
	)
	if (!bytes) return null
	const text = new TextDecoder().decode(bytes)
	if (parsePublishBinding(text)) return null
	const plan = await createPublishBuildPlan({
		manifestPath: 'package.json',
		bytes,
	})
	if (!plan.assetDirectory) return null
	if (!(await isPublishOffloadEnabledFor(db, request.actor.userId, orgId)))
		throw new McpCallerError('This build provider needs publish-offload.')
	const provider = await loadBuildProvider(
		env,
		input.baseUrl,
		orgId,
		binding.provider_package_id,
	)
	if (
		provider.provider !== binding.provider_id ||
		provider.commit !== binding.provider_commit
	)
		throw new McpCallerError(
			'The provider changed. Ask an owner to review and bind the new commit.',
		)
	await authorize(
		{ env, request },
		'package:execute',
		packageResource(provider.savedPackage),
	)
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
	try {
		const outcome = await runSavedPackageModuleOnce({
			env,
			baseUrl: input.baseUrl,
			actor: {
				orgId,
				sourceId: 'internal:build-provider',
				request: inheritRequest(request),
			},
			savedPackage: provider.savedPackage,
			invocationName: builderExport,
			moduleSelector: { kind: 'export', exportName: builderExport },
			sourceRevision: { pinnedCommit: binding.provider_commit },
			params: {
				...created,
				builderDigest: deployedPublishBuilderDigest(),
				packageId,
				packageName: input.packageName,
				commit,
				assetDirectory: plan.assetDirectory,
				builderVersion: publishBuilderVersion,
			},
			idempotencyKey: null,
			invocationId: null,
			source: 'build-provider',
			topic: null,
			notFoundCode: 'export_not_found',
			executorTimeoutMs: 30000,
			signal: AbortSignal.timeout(30000),
		})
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
		while (Date.now() < deadline) {
			const row = await getPublishBuild(db, buildId)
			if (row?.status === 'sealed') {
				const current = await resolveBuildBinding(db, orgId, packageId)
				if (
					!current ||
					current.approval_id !== binding.approval_id ||
					current.provider_package_id !== binding.provider_package_id ||
					current.provider_commit !== binding.provider_commit
				)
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
			await new Promise((resolve) => setTimeout(resolve, 5000))
		}
		throw new McpCallerError(
			'The provider did not finish uploading within ten minutes.',
		)
	} catch (error) {
		// A revoked/failed dispatch must not leave a usable upload or publish ID.
		await db
			.prepare(
				"UPDATE publish_builds SET status='rejected', expires_at=? WHERE id=? AND status IN ('uploading','sealed')",
			)
			.bind(new Date().toISOString(), buildId)
			.run()
		throw error
	}
}
