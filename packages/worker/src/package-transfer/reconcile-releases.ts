import * as Sentry from '@sentry/cloudflare'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { runArtifactsGitWithRetry } from '#worker/repo/artifacts-git-retry.ts'
import {
	deleteStagedPackageTransferRef,
	reconcileStagedPackageTransferBranch,
} from '#worker/repo/published-source-sync.ts'

type StagedRef = {
	repo_id: string
	ref: string
	source_id: string
	branch: string
	old_commit: string
	staged_commit: string
}

export async function reconcileTransferReleases(env: Env, transferId: string) {
	const rows = await env.APP_DB.prepare(
		`SELECT repo_id, ref, source_id, branch, old_commit, staged_commit
		 FROM package_transfer_staged_releases WHERE transfer_id = ? AND state = 'pending'`,
	)
		.bind(transferId)
		.all<StagedRef>()
	for (const row of rows.results) {
		let reason: string | null = null
		try {
			const result = await runArtifactsGitWithRetry(
				() =>
					reconcileStagedPackageTransferBranch({
						env,
						repoId: row.repo_id,
						ref: row.ref,
						branch: row.branch,
						commit: row.staged_commit,
						expectedDefaultBranchCommit: row.old_commit,
					}),
				[100, 400],
			)
			if (result === 'main_moved')
				reason =
					'The default branch changed; compare-and-swap did not write it.'
		} catch (error) {
			reportHandledError('transfer-reconcile-git-failed', error)
			reason =
				'Git could not confirm the staged release fast-forward after bounded transient retries.'
		}
		await env.APP_DB.prepare(
			`UPDATE package_transfer_staged_releases SET state = ?, reason = ?
			 WHERE repo_id = ? AND ref = ? AND state = 'pending'`,
		)
			.bind(reason ? 'parked' : 'reconciled', reason, row.repo_id, row.ref)
			.run()
		if (reason) {
			Sentry.captureMessage('Package transfer branch reconciliation parked', {
				level: 'error',
				extra: { transferId, sourceId: row.source_id, reason },
			})
		}
	}
	const parked = await env.APP_DB.prepare(
		`SELECT source_id, reason FROM package_transfer_staged_releases
		 WHERE transfer_id = ? AND state = 'parked'`,
	)
		.bind(transferId)
		.all<{ source_id: string; reason: string }>()
	return parked.results
}

export async function expireTransferReleases(env: Env, now: Date) {
	const rows = await env.APP_DB.prepare(
		`SELECT release.repo_id, release.ref, release.source_id, release.branch,
		        release.old_commit, release.staged_commit
		 FROM package_transfer_staged_releases AS release
		 WHERE release.expires_at <= ?1
		   AND (release.cleanup_retry_at IS NULL OR release.cleanup_retry_at <= ?1) AND (
		   release.state IN ('staged', 'reconciled') OR (
		     release.state = 'parked' AND NOT EXISTS (
		       SELECT 1 FROM entity_sources AS source WHERE source.id = release.source_id
		        AND source.deleted_at IS NULL
		        AND (source.published_commit = release.staged_commit OR source.serving_commit = release.staged_commit)
		     )
		   )
		 ) ORDER BY COALESCE(release.cleanup_retry_at, release.expires_at), release.repo_id, release.ref LIMIT 10`,
	)
		.bind(now.getTime())
		.all<StagedRef>()
	for (const row of rows.results) {
		try {
			await deleteStagedPackageTransferRef({
				env,
				repoId: row.repo_id,
				ref: row.ref,
				commit: row.staged_commit,
			})
			await env.APP_DB.prepare(
				'DELETE FROM package_transfer_staged_releases WHERE repo_id = ? AND ref = ?',
			)
				.bind(row.repo_id, row.ref)
				.run()
		} catch (error) {
			reportHandledError('expire-transfer-release-ref', error)
			await env.APP_DB.prepare(
				`UPDATE package_transfer_staged_releases SET cleanup_retry_at = ?
				 WHERE repo_id = ? AND ref = ?`,
			)
				.bind(now.getTime() + 15 * 60_000, row.repo_id, row.ref)
				.run()
		}
	}
}
