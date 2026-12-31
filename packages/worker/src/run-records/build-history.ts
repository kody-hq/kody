import type { BuildFilters } from '#universal/builds.ts'
import { redactBuildText } from './build-output.ts'
import {
	decodeWorkflowProjectionCursor,
	encodeWorkflowProjectionCursor,
	parseWorkflowProjectionProgress,
} from './workflow-projection.ts'

const workflowNames = {
	Check: 'packageCheck',
	Push: 'packagePublishReconciledPush',
	Publish: 'packagePublishExternalPush',
	Local: 'localBuild',
	Context: 'contextBuild',
}
export const buildWorkflowPredicate = `source_type = 'inline'
	AND workflow_name IN ('packageCheck', 'packagePublishExternalPush', 'packagePublishReconciledPush')`

const repoSql = `COALESCE(kody_id, json_extract(progress_json, '$.checkRepo'))`
const phaseSql = `json_extract(progress_json, '$.phase')`
// The workflow engine completes a check even when the owner's checks fail,
// and errors a publish held for approval. Keep the two meanings separate.
const stateSql = `CASE
	WHEN status = 'cancelled' THEN 'cancelled'
	WHEN COALESCE(status, '') NOT IN ('complete','errored','terminated') THEN 'active'
	WHEN ${phaseSql} IN ('held_for_approval','approval_required') THEN 'approval'
	WHEN ${phaseSql} IN ('deduped','superseded') THEN 'skipped'
	WHEN status != 'complete' OR ${phaseSql} = 'checks_failed' THEN 'failed'
	WHEN workflow_name = 'packageCheck' AND COALESCE(${phaseSql}, '') != 'checks_passed' THEN 'finished'
	ELSE 'passed' END`

type Row = {
	id: string
	repo: string | null
	package_id: string | null
	source_id: string | null
	workflow_name: string
	enqueued_commit: string | null
	status: string | null
	state: NonNullable<BuildFilters['state']>
	progress_json: string | null
	created_at: string
	updated_at: string
	completed_at: string | null
	last_error: string | null
	retry_hint: string | null
}

export type BuildListInput = BuildFilters & {
	owner: string
	afterRevision?: string
	id?: string
	since?: string
	limit: number
	sourceId?: string
	upload?: boolean
}

function buildRecord(row: Row) {
	const kind =
		row.workflow_name === workflowNames.Check
			? ('Check' as const)
			: row.workflow_name === workflowNames.Push
				? ('Push' as const)
				: row.workflow_name === workflowNames.Local
					? ('Local' as const)
					: row.workflow_name === workflowNames.Context
						? ('Context' as const)
						: ('Publish' as const)
	return {
		sourceId: row.source_id,
		updatedAt: row.updated_at,
		run: {
			id: row.id,
			packageId: row.package_id,
			repo: row.repo,
			commit: row.enqueued_commit,
			kind,
			created: row.created_at,
			ended: row.completed_at,
			progress: parseWorkflowProjectionProgress(row.progress_json),
			active: row.state === 'active',
			state: row.state,
			status:
				row.state === 'active'
					? row.status === 'creating'
						? 'queued'
						: (row.status ?? 'unknown')
					: row.state,
			error: row.last_error ? redactBuildText(row.last_error) : null,
			retry: row.retry_hint,
		},
	}
}

// Permanent: restored projections can predate the built-in dispatch marker.
// Match only owner-scoped keys that Kody issued for these operations.
const originalKeys = [
	[workflowNames.Check, 'v1:'],
	[workflowNames.Check, 'commit-v1:'],
	[workflowNames.Push, 'v1:'],
	[workflowNames.Publish, 'v3:'],
	[workflowNames.Publish, 'v2:'],
	[workflowNames.Publish, '{'],
] as const

const originalBuild = originalKeys
	.map(() => '(workflow_name = ? AND instr(idempotency_key, ?) = 1)')
	.join(' OR ')

export function queryBuilds(sql: SqlStorage, input: BuildListInput) {
	const clauses: Array<string> = []
	const params: Array<SqlStorageValue> = originalKeys.flatMap(
		([name, version]) => [name, input.owner + ':' + name + ':' + version],
	)
	function where(clause: string, ...values: Array<string>) {
		clauses.push(clause)
		params.push(...values)
	}
	if (input.id) where('id = ?', input.id)
	if (input.sourceId) where('source_id = ?', input.sourceId)
	if (input.upload) where('source_id IS NULL')
	if (input.repo) where(repoSql + ' = ?', input.repo)
	if (input.kind) where('workflow_name = ?', workflowNames[input.kind])
	if (input.since) where('created_at >= ?', input.since)
	if (input.state) where(stateSql + ' = ?', input.state)
	if (input.q) {
		const term = input.q.toLowerCase()
		where(
			`(instr(lower(id), ?) OR instr(lower(${repoSql}), ?) OR instr(lower(enqueued_commit), ?)
			   OR instr(lower(json_extract(progress_json, '$.gitRef')), ?))`,
			term,
			term,
			term,
			term,
		)
	}
	const after = input.after && decodeWorkflowProjectionCursor(input.after)
	const before = input.before && decodeWorkflowProjectionCursor(input.before)
	if (after) where('(created_at, id) > (?, ?)', after.createdAt, after.id)
	else if (before)
		where('(created_at, id) < (?, ?)', before.createdAt, before.id)
	const order = after ? 'ASC' : 'DESC'
	// Keep pre-publish builds out of workflow projections. They have a
	// ticket deadline and an executor, but no workflow instance to run or
	// cancel. Use one ordered cursor across both sets, including for search.
	const rows = sql
		.exec<Row>(
			`SELECT id, package_id, source_id, workflow_name, enqueued_commit, created_at,
			completed_at, updated_at, progress_json, status, last_error, retry_hint,
			${repoSql} AS repo, ${stateSql} AS state
		FROM (
			SELECT id, package_id, source_id, workflow_name, enqueued_commit, created_at, completed_at,
				CASE WHEN completed_at IS NULL THEN max(updated_at,
					COALESCE((SELECT at FROM build_events e WHERE e.workflow_id = workflow_projections.id
						ORDER BY seq DESC LIMIT 1), updated_at))
					ELSE updated_at END AS updated_at,
				progress_json, status, last_error, retry_hint, kody_id
			FROM workflow_projections WHERE ${buildWorkflowPredicate}
				AND (is_package_build = 1 OR (is_package_build IS NULL AND (${originalBuild})))
			UNION ALL
			SELECT id, package_id, source_id, CASE WHEN origin = 'cli' THEN 'localBuild' ELSE 'contextBuild' END,
				enqueued_commit, created_at, completed_at, COALESCE(completed_at, created_at), progress_json,
				status, last_error, NULL, kody_id
			FROM build_uploads
		) WHERE ${clauses.join(' AND ') || '1'}
		ORDER BY created_at ${order}, id ${order} LIMIT ?`,
			...params,
			input.limit + 1,
		)
		.toArray()
	const more = rows.length > input.limit
	if (more) rows.pop()
	if (after) rows.reverse()
	const first = rows[0]
	const last = rows.at(-1)
	return {
		records: rows.map(buildRecord),
		previousCursor:
			(after ? more : before) && first
				? encodeWorkflowProjectionCursor({
						createdAt: first.created_at,
						id: first.id,
					})
				: null,
		nextCursor:
			(after || more) && last
				? encodeWorkflowProjectionCursor({
						createdAt: last.created_at,
						id: last.id,
					})
				: null,
	}
}

export function previousSuccessfulBuild(
	sql: SqlStorage,
	owner: string,
	record: ReturnType<typeof buildRecord>,
) {
	const { run } = record
	if (!run.repo) return null
	const { records } = queryBuilds(sql, {
		owner,
		repo: run.repo,
		kind: run.kind,
		sourceId: record.sourceId ?? undefined,
		upload: run.kind === 'Check' && !record.sourceId,
		state: 'passed',
		limit: 1,
		before: encodeWorkflowProjectionCursor({
			createdAt: run.created,
			id: run.id,
		}),
	})
	const previous = records[0]?.run
	return previous?.ended
		? {
				id: previous.id,
				commit: previous.commit,
				created: previous.created,
				ended: previous.ended,
			}
		: null
}

export function buildAttempts(sql: SqlStorage, workflowId: string) {
	// A workflow step can retry. Read the short attempt history and its
	// retained console output in one trip without serializing run metadata.
	const rows = sql
		.exec<{
			id: string
			started_at: string
			duration_ms: number | null
			status: string
			error_message: string | null
			started_by_username: string | null
		}>(
			`SELECT id, started_at, duration_ms, status, error_message, started_by_username
		FROM runs WHERE workflow_id = ? AND surface = 'workflow' AND finished_at IS NOT NULL
		ORDER BY started_at DESC, id DESC LIMIT 20`,
			workflowId,
		)
		.toArray()
		.reverse()
	const attempts = rows.map((row) => ({
		id: row.id,
		started: row.started_at,
		duration: row.duration_ms,
		status: row.status,
		user: row.started_by_username,
		error: row.error_message ? redactBuildText(row.error_message) : null,
		logs: [] as Array<{ level: string; message: string }>,
	}))
	if (!attempts.length) return attempts
	const byId = new Map(attempts.map((a) => [a.id, a]))
	const logs = sql.exec<{ run_id: string; level: string; message: string }>(
		`SELECT run_id, level, message FROM run_logs WHERE run_id IN (${attempts.map(() => '?').join(', ')})
		 ORDER BY run_id, sequence`,
		...byId.keys(),
	)
	for (const log of logs)
		byId.get(log.run_id)?.logs.push({
			level: log.level,
			message: redactBuildText(log.message),
		})
	return attempts
}
