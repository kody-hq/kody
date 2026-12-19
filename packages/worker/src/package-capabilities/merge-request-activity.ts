import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import type { PackageMergeRequestCheckStatus } from '#universal/loader-data.ts'

type ActivityKey = {
	id: string
	packageId: string
	ownerUserId: string
}

type ActivityColumn =
	| 'merge_activity'
	| 'branch_check_activity'
	| 'merge_check_activity'

type Activity = {
	headCommit: string
	expiresAt: number
	status: PackageMergeRequestCheckStatus
}

export async function startMergeRequestActivity(
	db: D1Database,
	input: ActivityKey & { column: ActivityColumn; headCommit: string },
) {
	const { id, packageId, ownerUserId, column, headCommit } = input
	const running = JSON.stringify({
		token: crypto.randomUUID(),
		headCommit,
		expiresAt: Date.now() + outboundTimeoutMs.durableObjectLongWork,
		status: 'running',
	})
	const key = [id, packageId, ownerUserId]
	try {
		await db
			.prepare(
				`UPDATE package_merge_requests SET ${column} = ?
				WHERE id = ? AND package_id = ? AND owner_user_id = ?
					AND status = 'open' AND head_commit = ?`,
			)
			.bind(running, ...key, headCommit)
			.run()
	} catch (error) {
		reportHandledError('start-package-merge-request-activity', error)
	}
	return async (status: 'passed' | 'failed' | null = null) => {
		try {
			await db
				.prepare(
					`UPDATE package_merge_requests SET ${column} = ?
					WHERE id = ? AND package_id = ? AND owner_user_id = ? AND ${column} = ?`,
				)
				.bind(
					status ? JSON.stringify({ headCommit, status }) : null,
					...key,
					running,
				)
				.run()
		} catch (error) {
			reportHandledError('finish-package-merge-request-activity', error)
		}
	}
}

export async function loadPackageMergeRequestActivity(
	db: D1Database,
	input: Pick<ActivityKey, 'packageId' | 'ownerUserId'>,
) {
	const { results } = await db
		.prepare(
			`SELECT id, merge_activity, branch_check_activity, merge_check_activity
			FROM package_merge_requests WHERE package_id = ? AND owner_user_id = ?`,
		)
		.bind(input.packageId, input.ownerUserId)
		.all<Record<ActivityColumn, string | null> & { id: string }>()
	const activity = new Map(results.map((row) => [row.id, row]))
	const now = Date.now()
	return (request: { id: string; status: string; headCommit: string }) => {
		const row = activity.get(request.id)
		function read(raw: string | null | undefined, matchHead = true) {
			if (!raw) return null
			const value = JSON.parse(raw) as Activity
			if (matchHead && value.headCommit !== request.headCommit) return null
			if (value.status === 'running' && value.expiresAt <= now) return null
			return value.status
		}
		const mergeCheck = read(row?.merge_check_activity)
		return {
			merging:
				request.status === 'open' &&
				read(row?.merge_activity, false) === 'running',
			checkStatus: mergeCheck ?? read(row?.branch_check_activity),
			checkStatusSource: mergeCheck ? ('merge' as const) : ('branch' as const),
		}
	}
}
