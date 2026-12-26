import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { openKodyPackageMergeRequest } from '#worker/package-capabilities/package-merge-requests.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { isSavedPackageLocked } from '#worker/package-registry/package-publish-lock.ts'
import { refreshSavedPackageProjection } from '#worker/package-registry/service.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	fastForwardPackageCodemodBranch,
	writePackageHistoryRepairBranch,
} from '#worker/repo/published-source-sync.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { publishCodemodBranchCommit } from './engine.ts'
import { codemodParentFixAt } from './kody-commit.ts'
import {
	assertPackageCodemodStepCurrent,
	createPackageCodemodRun,
	insertPackageCodemodRunItem,
	packageHistoryRepairId,
	savePackageCodemodRunStep,
} from './ledger.ts'

const historyRepairBranch = `kody/codemod-${packageHistoryRepairId}`

const historyRepairCommitMessage = [
	'Reconnect history cut by an earlier Kody migration',
	'',
	'A Kody codemod published before the parent fix committed with no parent,',
	'so the commits before it were no longer in this history. This merge adds',
	'them back as parents. The files are unchanged and no commit is rewritten.',
].join('\n')

type PackageHistoryRepairStatus =
	| 'repaired'
	| 'would_repair'
	| 'proposed'
	| 'clean'
	| 'skipped'
	| 'failed'

export type PackageHistoryRepairItem = {
	packageId: string
	kodyId: string
	status: PackageHistoryRepairStatus
	grafts: Array<string>
	beforeCommit: string | null
	commit: string | null
	detail: string | null
}

type Candidate = {
	userId: OwnerId
	packageId: string
	kodyId: string
	sourceId: string
	lockedAt: string | null
	cuts: Map<string, string>
}

/**
 * Packages a pre-fix codemod wrote while they were listed publicly. Making a
 * package private unpublishes (deletes) its listing, so a listing created
 * before the codemod item proves the package stayed public and every
 * replaced commit was the served published commit. Private, hidden, and
 * relisted packages are never candidates, so no private history is joined
 * to a public remote.
 */
async function listHistoryRepairCandidates(
	db: D1Database,
	input: { after: string; packageIds: ReadonlyArray<string> | null },
): Promise<Array<Candidate>> {
	const packageFilter = input.packageIds?.length
		? ` AND p.id IN (${input.packageIds.map(() => '?').join(', ')})`
		: ''
	const { results } = await db
		.prepare(
			`SELECT p.user_id, p.id AS package_id, p.kody_id, p.source_id, p.locked_at,
				i.before_commit, i.after_commit, r.before_commit AS reverted_root
			FROM package_codemod_run_items i
			JOIN saved_packages p ON p.id = i.package_id AND p.user_id = i.user_id${andLiveDeletedAtSql('p')}
			JOIN community_listings l ON l.package_id = p.id AND l.owner_user_id = p.user_id
			LEFT JOIN package_codemod_run_items r ON i.status = 'reverted'
				AND r.package_id = i.package_id AND r.id <> i.id
				AND r.status = 'reverted' AND r.after_commit = i.after_commit
			WHERE i.status IN ('applied', 'reverted')
				AND i.before_commit IS NOT NULL AND i.after_commit IS NOT NULL
				AND i.before_commit <> i.after_commit
				AND julianday(i.created_at) < julianday(?)
				AND l.status = 'active'
				AND julianday(l.created_at) < julianday(i.created_at)
				AND p.is_private = 0 AND p.hidden = 0
				AND p.codemods_opted_out_at IS NULL
				AND NOT EXISTS (
					SELECT 1 FROM package_codemod_run_items d
					JOIN package_codemod_runs dr ON dr.id = d.run_id
					WHERE d.package_id = p.id AND d.status = 'declined'
						AND dr.codemod_id = ?
				)
				AND p.id > ?${packageFilter}
			ORDER BY p.id, i.created_at`,
		)
		.bind(
			codemodParentFixAt,
			packageHistoryRepairId,
			input.after,
			...(input.packageIds ?? []),
		)
		.all<Record<string, unknown>>()
	const candidates = new Map<string, Candidate>()
	for (const row of results) {
		const packageId = String(row['package_id'])
		let candidate = candidates.get(packageId)
		if (!candidate) {
			candidate = {
				userId: String(row['user_id']) as OwnerId,
				packageId,
				kodyId: String(row['kody_id']),
				sourceId: String(row['source_id']),
				lockedAt: row['locked_at'] == null ? null : String(row['locked_at']),
				cuts: new Map(),
			}
			candidates.set(packageId, candidate)
		}
		candidate.cuts.set(
			String(row['after_commit']),
			String(row['before_commit']),
		)
		// A revert overwrites the item's after_commit with the revert commit;
		// the revert's own item keeps the cut root as its before_commit.
		if (row['reverted_root'] != null) {
			candidate.cuts.set(
				String(row['reverted_root']),
				String(row['before_commit']),
			)
		}
	}
	return [...candidates.values()]
}

async function repairPackage(input: {
	env: Env
	baseUrl: string
	apply: boolean
	candidate: Candidate
}): Promise<PackageHistoryRepairItem> {
	const { candidate } = input
	const item = (
		status: PackageHistoryRepairStatus,
		rest: Partial<PackageHistoryRepairItem> = {},
	): PackageHistoryRepairItem => ({
		packageId: candidate.packageId,
		kodyId: candidate.kodyId,
		status,
		grafts: [],
		beforeCommit: null,
		commit: null,
		detail: null,
		...rest,
	})
	const source = await getEntitySourceById(input.env.APP_DB, candidate.sourceId)
	const publishedCommit = source?.published_commit ?? null
	if (!publishedCommit) {
		return item('skipped', { detail: 'No published commit.' })
	}
	if (source?.serving_commit && source.serving_commit !== publishedCommit) {
		return item('skipped', {
			detail: 'A publish is held for approval; repair after it settles.',
		})
	}
	const repaired = (
		status: PackageHistoryRepairStatus,
		rest: Partial<PackageHistoryRepairItem> = {},
	) => item(status, { beforeCommit: publishedCommit, ...rest })
	const branch = await writePackageHistoryRepairBranch({
		env: input.env,
		userId: candidate.userId,
		sourceId: candidate.sourceId,
		expectedPublishedCommit: publishedCommit,
		cuts: candidate.cuts,
		branch: historyRepairBranch,
		commitMessage: historyRepairCommitMessage,
		write: input.apply,
	})
	if (branch.grafts.length === 0) return repaired('clean')
	if (!input.apply || !branch.commit) {
		return repaired('would_repair', { grafts: branch.grafts })
	}
	const commit = branch.commit
	const mergeRequest = async (title: string) =>
		await openKodyPackageMergeRequest({
			env: input.env,
			ownerUserId: candidate.userId,
			packageId: candidate.packageId,
			branch: historyRepairBranch,
			codemodId: packageHistoryRepairId,
			title,
			description: historyRepairCommitMessage,
		})
	if (isSavedPackageLocked(candidate.lockedAt)) {
		await mergeRequest('Kody history repair: reconnect cut history')
		return repaired('proposed', { grafts: branch.grafts, commit })
	}
	const published = await publishCodemodBranchCommit({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: candidate.userId,
		sourceId: candidate.sourceId,
		branch: historyRepairBranch,
		commit,
	})
	if (
		published.status !== 'published' &&
		published.status !== 'already_published'
	) {
		return repaired('failed', {
			grafts: branch.grafts,
			commit,
			detail: `History repair publish returned ${published.status}.`,
		})
	}
	const fastForward = await fastForwardPackageCodemodBranch({
		env: input.env,
		userId: candidate.userId,
		sourceId: candidate.sourceId,
		branch: historyRepairBranch,
		commit,
		expectedDefaultBranchCommit: publishedCommit,
	})
	if (fastForward === 'main_moved') {
		await mergeRequest('Bring Kody history repair into main')
	}
	await refreshSavedPackageProjection({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: candidate.userId,
		packageId: candidate.packageId,
		sourceId: candidate.sourceId,
		audit: null,
	})
	return repaired('repaired', {
		grafts: branch.grafts,
		commit,
		detail:
			fastForward === 'main_moved'
				? 'Published; main had moved, so a merge request brings the repair into main.'
				: null,
	})
}

type HistoryRepairCursor = {
	after: string
	packageIds: ReadonlyArray<string> | null
}

function encodeHistoryRepairCursor(cursor: HistoryRepairCursor) {
	return btoa(JSON.stringify(cursor))
}

function decodeHistoryRepairCursor(cursor: string): HistoryRepairCursor {
	const parsed = JSON.parse(atob(cursor)) as Partial<HistoryRepairCursor>
	if (typeof parsed.after !== 'string') {
		throw new Error('Invalid history repair cursor.')
	}
	return {
		after: parsed.after,
		packageIds: Array.isArray(parsed.packageIds)
			? parsed.packageIds.map(String)
			: null,
	}
}

/**
 * One page of the fleet history repair. The cursor carries the package
 * filter, so continuing a canary never widens it. Each page is a separate ledger run so
 * a repair commit is reported as Kody-authored like any codemod write.
 */
export async function runPackageHistoryRepairStep(input: {
	env: Env
	baseUrl: string
	initiatedByUserId: string
	apply: boolean
	cursor: string | null
	limit: number
	packageIds: ReadonlyArray<string> | null
}): Promise<{
	runId: string | null
	items: Array<PackageHistoryRepairItem>
	nextCursor: string | null
}> {
	const scope = input.cursor
		? decodeHistoryRepairCursor(input.cursor)
		: { after: '', packageIds: input.packageIds }
	if (
		input.packageIds &&
		[...input.packageIds].sort().join(',') !==
			[...(scope.packageIds ?? [])].sort().join(',')
	) {
		throw new Error(
			'packageIds must match the filter the cursor was issued for.',
		)
	}
	const candidates = await listHistoryRepairCandidates(input.env.APP_DB, scope)
	const page = candidates.slice(0, input.limit)
	const run = input.apply
		? await createPackageCodemodRun(input.env.APP_DB, {
				id: crypto.randomUUID(),
				codemodId: packageHistoryRepairId,
				mode: 'apply',
				scopeUserId: null,
				initiatedByUserId: input.initiatedByUserId,
			})
		: null
	const runId = run?.id ?? null
	const items: Array<PackageHistoryRepairItem> = []
	for (const candidate of page) {
		if (run) await assertPackageCodemodStepCurrent(input.env.APP_DB, run)
		let result: PackageHistoryRepairItem
		try {
			result = await repairPackage({
				env: input.env,
				baseUrl: input.baseUrl,
				apply: input.apply,
				candidate,
			})
		} catch (error) {
			reportHandledError('package-history-repair', error)
			result = {
				packageId: candidate.packageId,
				kodyId: candidate.kodyId,
				status: 'failed',
				grafts: [],
				beforeCommit: null,
				commit: null,
				detail: getErrorMessage(error),
			}
		}
		items.push(result)
		if (
			runId &&
			(result.status === 'repaired' || result.status === 'proposed')
		) {
			await insertPackageCodemodRunItem(input.env.APP_DB, {
				id: crypto.randomUUID(),
				runId,
				userId: candidate.userId,
				packageId: candidate.packageId,
				kodyId: candidate.kodyId,
				status: result.status === 'repaired' ? 'applied' : 'proposed',
				beforeCommit: result.beforeCommit,
				...(result.status === 'repaired'
					? { afterCommit: result.commit }
					: { proposedCommit: result.commit }),
			})
		}
	}
	if (run) await savePackageCodemodRunStep(input.env.APP_DB, run, 'completed')
	return {
		runId,
		items,
		nextCursor:
			candidates.length > page.length && page.length > 0
				? encodeHistoryRepairCursor({
						after: page.at(-1)!.packageId,
						packageIds: scope.packageIds,
					})
				: null,
	}
}
