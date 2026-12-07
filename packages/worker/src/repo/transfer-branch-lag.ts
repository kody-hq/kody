import { reportHandledError } from '#worker/outbound/typed-failure.ts'

export async function hasUnreconciledTransfer(
	db: D1Database,
	sourceId: string,
	publishedCommit: string | null,
) {
	if (!publishedCommit) return false
	return Boolean(
		await db
			.prepare(
				`SELECT 1 FROM package_transfer_staged_releases
			 WHERE source_id = ? AND staged_commit = ? AND state IN ('pending', 'parked')`,
			)
			.bind(sourceId, publishedCommit)
			.first(),
	)
}

export const transferBranchLagMessage =
	'The published transfer release has not been reconciled with the source branch. Reconcile the branch before pushing or publishing.'

export async function hasTransferWriteBlock(input: {
	db: D1Database
	sourceId: string
	repoId: string
	publishedCommit: string | null
	readHead: () => Promise<{ branch: string; commit: string | null }>
}) {
	const { db, sourceId, repoId, publishedCommit } = input
	if (!publishedCommit) return false
	const rows = await db
		.prepare(
			`SELECT repo_id, branch, state FROM package_transfer_staged_releases
			 WHERE source_id = ? AND staged_commit = ?
			   AND state IN ('pending', 'parked')`,
		)
		.bind(sourceId, publishedCommit)
		.all<{ repo_id: string; branch: string; state: 'pending' | 'parked' }>()
	if (rows.results.length === 0) return false
	if (
		rows.results.some(
			(row) => row.state === 'pending' || row.repo_id !== repoId,
		)
	)
		return true

	let head
	try {
		head = await input.readHead()
	} catch (error) {
		reportHandledError('transfer-recovery-read-head', error)
		return true
	}
	if (
		head.commit !== publishedCommit ||
		rows.results.some(({ branch }) => branch !== head.branch)
	) {
		return true
	}

	await db
		.prepare(
			`UPDATE package_transfer_staged_releases SET state = 'reconciled', reason = NULL
			 WHERE source_id = ?1 AND repo_id = ?2 AND staged_commit = ?3 AND branch = ?4
			   AND state = 'parked'
			   AND EXISTS (
			     SELECT 1 FROM entity_sources WHERE id = ?1 AND repo_id = ?2
			       AND published_commit = ?3 AND deleted_at IS NULL
			   )`,
		)
		.bind(sourceId, repoId, publishedCommit, head.branch)
		.run()
	return await hasUnreconciledTransfer(db, sourceId, publishedCommit)
}
