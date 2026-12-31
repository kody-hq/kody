import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import {
	withDeadline,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
import { authorizePackageWrite } from '#worker/authorization/authorize.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	getSavedPackageById,
	listSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'
import {
	isGitCommitSha,
	isSavedPackageLocked,
} from '#worker/package-registry/package-publish-lock.ts'
import { getEntitySourceByIdForUser } from '#worker/repo/entity-sources.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	listArtifactSourceNamedRefs,
	resolveArtifactSourceHead,
	resolveArtifactSourceNamedRef,
} from '#worker/repo/artifacts.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import {
	createRepoChecksError,
	RepoChecksPlatformError,
} from '#worker/repo/repo-checks-failed-error.ts'
import { packageRunResultKey } from '#worker/repo/package-run-staging-keys.ts'
import {
	packageOwnerEntitlementEmail,
	resolvePackageOwnerContext,
} from '#worker/package-registry/package-owner.ts'
import { requestLineage } from '#worker/request-context/request-context.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { setWorkflowProjectionProgress } from '#worker/run-records/service.ts'
import {
	durablePackageCheckWorkflowCode,
	packageCheckWorkflowName,
} from './package-check-run.constants.ts'

type CommitTarget = {
	packageId: string
	sourceId: string
	commit: string
	rerunOf?: string
	gitRef?: string
}

export type CheckRepository = {
	repo: string
	selection?: { ref: string; commit: string }
}

async function authorizeCheck(
	env: Env,
	request: RequestContext,
	saved: SavedPackageRecord,
) {
	await authorizePackageWrite(
		{ env, request },
		{ id: saved.id, userId: request.org.id, label: saved.name },
		'package:publish',
	)
	if (isSavedPackageLocked(saved.lockedAt))
		throw new McpCallerError(
			'This repository is protected. Open a merge request to check changes.',
		)
}

async function checkSource(env: Env, request: RequestContext, repo: string) {
	const userId = request.org.id
	const saved = (
		await listSavedPackagesByUserId(env.APP_DB, {
			userId,
			idsOrKodyIds: [repo],
		})
	).find((item) => item.kodyId === repo)
	if (!saved)
		throw new McpCallerError('Choose a repository with a Kody package.')
	await authorizeCheck(env, request, saved)
	const source = await getEntitySourceByIdForUser(env.APP_DB, {
		id: saved.sourceId,
		userId,
	})
	if (!source) throw new McpCallerError('The package source is missing.')
	return { saved, source }
}

export async function listBuildRefs(
	env: Env,
	request: RequestContext,
	repo: string,
) {
	const { source } = await checkSource(env, request, repo)
	return listArtifactSourceNamedRefs(env, source.repo_id)
}

async function selectTarget(
	env: Env,
	request: RequestContext,
	{ repo, selection }: CheckRepository,
) {
	const { saved, source } = await checkSource(env, request, repo)
	const target = { packageId: saved.id, sourceId: source.id }
	if (selection) {
		// Compare against a fresh advertisement. Never run an arbitrary object ID
		// sent by the browser or silently switch to a different revision.
		const commit = await resolveArtifactSourceNamedRef(
			env,
			source.repo_id,
			selection.ref,
		)
		if (!commit || commit !== selection.commit)
			throw new McpCallerError(
				'The branch or tag changed. Select it again to check its latest commit.',
			)
		return { ...target, commit, gitRef: selection.ref }
	}
	const head = await withDeadline(
		{ label: 'artifacts.source_head', timeoutMs: outboundTimeoutMs.artifacts },
		() => resolveArtifactSourceHead(env, source.repo_id),
	)
	if (!head.commit)
		throw new McpCallerError('Push a commit before starting checks.')
	return { ...target, commit: head.commit, gitRef: 'refs/heads/' + head.branch }
}

// Recheck the live package binding and the starter's permissions both at
// enqueue and when a queued step actually runs.
async function loadTarget(
	env: Env,
	request: RequestContext,
	target: CommitTarget,
) {
	const userId = request.org.id
	const saved = await getSavedPackageById(env.APP_DB, {
		userId,
		packageId: target.packageId,
	})
	if (!saved || saved.sourceId !== target.sourceId)
		throw new McpCallerError('This build no longer has a repository here.')
	await authorizeCheck(env, request, saved)
	if (!isGitCommitSha(target.commit))
		throw new McpCallerError('This build has no saved commit to check.')
	return saved
}

export async function dispatchBuildCheck(
	env: Env,
	request: RequestContext,
	user: McpUserContext,
	input: CommitTarget | CheckRepository,
) {
	const userId = request.org.id
	const target: CommitTarget =
		'repo' in input ? await selectTarget(env, request, input) : input
	const saved = await loadTarget(env, request, target)
	const owner = await resolvePackageOwnerContext(env, { user, request })
	const { dispatchDurableRun } =
		await import('#mcp/capabilities/durable-escalation.ts')
	const outcome = await dispatchDurableRun({
		env,
		userId,
		userEmail: packageOwnerEntitlementEmail(owner),
		lineage: requestLineage(request),
		idempotencyParts: [
			packageCheckWorkflowName,
			'commit-v1',
			saved.id,
			saved.sourceId,
			target.commit,
			...(target.gitRef ? [target.gitRef] : []),
		],
		workflowName: packageCheckWorkflowName,
		packageContext: {
			packageId: saved.id,
			kodyId: saved.kodyId,
			sourceId: saved.sourceId,
		},
		enqueuedCommit: target.commit,
		rerunComplete: true,
		durableCode: durablePackageCheckWorkflowCode,
		durableParams: {
			...(target.rerunOf ? { rerunOf: target.rerunOf } : {}),
			...(target.gitRef ? { gitRef: target.gitRef } : {}),
		},
	})
	if (outcome.kind === 'failed') throw outcome.error
	return { id: outcome.handle.workflow_id }
}

export async function runCommitCheck(
	env: Env,
	request: RequestContext,
	id: string,
	target: CommitTarget,
) {
	const userId = request.org.id
	const context = {
		...(target.rerunOf ? { rerunOf: target.rerunOf } : {}),
		...(target.gitRef ? { gitRef: target.gitRef } : {}),
	}
	const progress = async (phase: string, message: string) => {
		await setWorkflowProjectionProgress({
			env,
			userId,
			id,
			progress: { phase, message, ...context },
		}).catch((error: unknown) =>
			reportHandledError('commit-check-progress', error),
		)
	}
	await progress('prepare', 'Checking access to the saved commit.')
	const saved = await loadTarget(env, request, target)
	await progress('clone', 'Cloning commit ' + target.commit.slice(0, 10) + '.')
	// Same checks as the approval page. No publish, branch move or write token.
	const result = await withDeadline(
		{
			label: 'repo_session.check_external_ref',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() =>
			repoSessionRpc(env, 'approve-publish-check-' + saved.id).checkExternalRef(
				{
					sourceId: saved.sourceId,
					build: { id, ...context },
					userId,
					commit: target.commit,
				},
			),
	)
	// Classify before reducing diagnostics. A lost staging object can be
	// retried by the workflow, while a broken package needs an author edit.
	if (!result.ok) {
		const failure = createRepoChecksError(result.results)
		if (failure instanceof RepoChecksPlatformError) throw failure
	}
	const checks = result.results.map(({ kind, ok, message }) => ({
		kind,
		ok,
		message,
	}))
	const failed = checks.filter((check) => !check.ok)
	await withDeadline(
		{ label: 'repo_session_blobs.put', timeoutMs: outboundTimeoutMs.r2 },
		() =>
			env.REPO_SESSION_BLOBS.put(
				packageRunResultKey(userId, id),
				JSON.stringify({
					kind: 'packageCheck',
					ok: result.ok,
					package_name: saved.name,
					checks,
					notices: [],
				}),
				{ httpMetadata: { contentType: 'application/json' } },
			),
	)
	await progress(
		result.ok ? 'checks_passed' : 'checks_failed',
		result.ok
			? 'All checks passed.'
			: (failed.map((c) => c.kind).join(', ') || 'Checks') + ' failed.',
	)
	return {
		ok: result.ok,
		package_name: saved.name,
		failed_checks: failed.length,
	}
}
