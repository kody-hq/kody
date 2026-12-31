/**
 * Workflow run projections stored in the per-user RunLog Durable Object.
 *
 * Per-user RunLog `workflow_projections` rows (DO identity is the user; no
 * `user_id` column) plus the Cloudflare Workflow binding name so a user with
 * multiple bindings can be projected correctly. This is correctness state for
 * idempotency and concurrent-workflow entitlements; it must never be derived
 * from pruned run-history rows.
 */

import { activeWorkflowStatusValues } from '#worker/package-runtime/workflow-statuses.ts'
import { reconciledPushPublishWorkflowName } from '#worker/jobs/reconciled-push-publish.constants.ts'

/**
 * Cloudflare Workflow binding names Kody may project. Expand the union when a
 * second binding ships; resolvers must stay exhaustive.
 */
const workflowBindingNames = ['DYNAMIC_CALLABLE_WORKFLOWS'] as const

export type WorkflowBindingName = (typeof workflowBindingNames)[number]

export function isWorkflowBindingName(
	value: string,
): value is WorkflowBindingName {
	return (workflowBindingNames as ReadonlyArray<string>).includes(value)
}

export type WorkflowProjectionSourceType = 'package' | 'inline'

/**
 * How a package workflow resolves its source on each attempt.
 *
 * - `latest`: every attempt runs the package's published revision at the time
 *   that attempt starts (the default, and the behavior of workflows queued
 *   before this field existed).
 * - `pinned`: every attempt must run the commit resolved at enqueue; an
 *   attempt refuses to run when the package was republished since.
 */
const workflowSourceRevisionPolicies = ['latest', 'pinned'] as const

export type WorkflowSourceRevisionPolicy =
	(typeof workflowSourceRevisionPolicies)[number]

export function parseWorkflowProjectionSourceRevision(
	value: unknown,
): WorkflowSourceRevisionPolicy | null {
	return value === 'latest' || value === 'pinned' ? value : null
}

export type WorkflowProjectionRecord = {
	isPackageBuild?: boolean
	id: string
	bindingName: string
	sourceType: WorkflowProjectionSourceType
	packageId: string | null
	kodyId: string | null
	sourceId: string | null
	workflowName: string
	exportName: string | null
	idempotencyKey: string
	runAt: string
	planDate: string | null
	status: string | null
	createdAt: string
	updatedAt: string
	completedAt: string | null
	lastError: string | null
	/** How to retry a run that failed in a way retrying fixes; null otherwise. */
	retryHint: string | null
	/** Package workflows: published commit resolved at enqueue (null before v14). */
	enqueuedCommit: string | null
	sourceRevision: WorkflowSourceRevisionPolicy | null
	/** Latest phase a running built-in run reported; null when it reports none. */
	progress: WorkflowProjectionProgress | null
}

/** Where a running workflow is: a phase and, when it is chunked, how far. */
export type WorkflowProjectionProgress = {
	phase: string
	/** An uploaded check resolves its repository only after reading the manifest. */
	checkRepo?: string
	rerunOf?: string
	/** Full branch or tag name when the check was requested. */
	gitRef?: string
	message: string
	done?: number
	total?: number
}

export function parseWorkflowProjectionProgress(
	value: unknown,
): WorkflowProjectionProgress | null {
	if (typeof value !== 'string' || !value) return null
	try {
		const parsed = JSON.parse(value) as Partial<WorkflowProjectionProgress>
		if (typeof parsed.phase !== 'string' || typeof parsed.message !== 'string')
			return null
		return {
			phase: parsed.phase,
			...(typeof parsed.checkRepo === 'string'
				? { checkRepo: parsed.checkRepo }
				: {}),
			...(typeof parsed.rerunOf === 'string'
				? { rerunOf: parsed.rerunOf }
				: {}),
			...(typeof parsed.gitRef === 'string' ? { gitRef: parsed.gitRef } : {}),
			message: parsed.message,
			...(typeof parsed.done === 'number' ? { done: parsed.done } : {}),
			...(typeof parsed.total === 'number' ? { total: parsed.total } : {}),
		}
	} catch {
		return null
	}
}

export type WorkflowProjectionUpsertInput = {
	/** Insert-only. Absent on older records, before built-in dispatches were tagged. */
	isPackageBuild?: boolean
	id: string
	bindingName: string
	sourceType: WorkflowProjectionSourceType
	packageId?: string | null
	kodyId?: string | null
	sourceId?: string | null
	workflowName: string
	exportName?: string | null
	idempotencyKey: string
	runAt: string
	planDate?: string | null
	status?: string | null
	createdAt?: string | null
	updatedAt?: string | null
	completedAt?: string | null
	lastError?: string | null
	/** Written with `lastError`; kept when a write carries no error. */
	retryHint?: string | null
	/** Insert-only: later status upserts never change it. */
	enqueuedCommit?: string | null
	/** Insert-only: later status upserts never change it. */
	sourceRevision?: WorkflowSourceRevisionPolicy | null
}

export type WorkflowProjectionReserveResult = {
	/** The returned projection is an active same-commit publish, not a new reservation. */
	skippedActivePublish?: true
	/**
	 * Active + creating count excluding this id so an idempotent re-reserve of
	 * the same workflow does not consume two entitlement slots.
	 */
	countBeforeReservation: number
	/** True when this id holds a `creating` reservation after the call. */
	reserved: boolean
	/** True when a new `creating` row was inserted by this call. */
	inserted: boolean
	projection: WorkflowProjectionRecord
}

export type PackagePublishProjectionScope = {
	bindingName: string
	packageId: string
	sourceId: string
	commit: string
}

export type PackagePublishCompetitionScope = PackagePublishProjectionScope & {
	runId: string
	completedOnly?: true
}

/** Mid-creation placeholder excluded from non-creating idempotency lookups. */
export const creatingWorkflowProjectionStatus = 'creating'

/**
 * Stale `creating` reservations older than this are pruned before reserve/count
 * and by retention alarms. Active/running projections are never TTL-pruned.
 */
export const workflowProjectionCreatingTtlMs = 10 * 60 * 1000

export const workflowProjectionActiveStatuses: ReadonlyArray<string> =
	activeWorkflowStatusValues

/** Statuses that occupy a concurrent-workflow entitlement slot. */
export const workflowProjectionReservationStatuses: ReadonlyArray<string> = [
	...workflowProjectionActiveStatuses,
	creatingWorkflowProjectionStatus,
]

/**
 * Keyset cursor for `workflow_projections` pages (newest first by
 * `created_at`, then `id`). Same encoding as the RunLog runs cursor, so
 * cursors minted before this helper existed still decode.
 */
export function encodeWorkflowProjectionCursor(position: {
	createdAt: string
	id: string
}) {
	return btoa(
		JSON.stringify({ startedAt: position.createdAt, id: position.id }),
	)
}

export function decodeWorkflowProjectionCursor(
	cursor: string,
): { createdAt: string; id: string } | null {
	try {
		const parsed = JSON.parse(atob(cursor)) as unknown
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return null
		}
		const record = parsed as Record<string, unknown>
		const createdAt = record['startedAt']
		const id = record['id']
		if (typeof createdAt !== 'string' || typeof id !== 'string') return null
		return { createdAt, id }
	} catch {
		return null
	}
}

/** True when `row` sorts strictly after the cursor position (older page). */
export function isAfterWorkflowProjectionCursor(
	row: { createdAt: string; id: string },
	cursor: { createdAt: string; id: string },
) {
	if (row.createdAt !== cursor.createdAt)
		return row.createdAt < cursor.createdAt
	return row.id < cursor.id
}

const publishWorkflowName = 'packagePublishExternalPush'

/**
 * Read-only recovery of package id and target commit from a durable publish
 * idempotency key, for backfilling rows queued before provenance columns were
 * filled. The optional version prefix is v2 or v3. Released keys
 * (`released:<id>`) carry nothing and return null.
 */
export function publishProvenanceFromIdempotencyKey(
	key: string,
): { packageId: string; commit: string } | null {
	const marker = `:${publishWorkflowName}:`
	const markerIndex = key.indexOf(marker)
	if (markerIndex <= 0) return null
	const rest = key.slice(markerIndex + marker.length).replace(/^v[23]:/, '')
	try {
		const parsed = JSON.parse(rest) as unknown
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return null
		}
		const record = parsed as Record<string, unknown>
		const packageId = record['packageId']
		const commit = record['newCommit']
		if (typeof packageId !== 'string' || !packageId.trim()) return null
		if (typeof commit !== 'string' || !commit.trim()) return null
		return { packageId: packageId.trim(), commit: commit.trim() }
	} catch {
		return null
	}
}

/** Match publish provenance after the caller filters by workflow binding. */
export function matchesPackagePublishProjection(
	row: WorkflowProjectionRecord,
	scope: PackagePublishProjectionScope,
) {
	if (row.sourceType !== 'inline' || row.enqueuedCommit !== scope.commit) {
		return false
	}
	if (row.workflowName === reconciledPushPublishWorkflowName) {
		return (
			(row.packageId === scope.packageId || row.packageId === null) &&
			(row.sourceId === scope.sourceId || row.sourceId === null) &&
			row.idempotencyKey.endsWith(
				`:${reconciledPushPublishWorkflowName}:v1:${scope.sourceId}:${scope.commit}`,
			)
		)
	}
	if (row.workflowName !== publishWorkflowName) return false
	const provenance = publishProvenanceFromIdempotencyKey(row.idempotencyKey)
	return (
		row.packageId === scope.packageId &&
		row.sourceId === scope.sourceId &&
		provenance?.packageId === scope.packageId &&
		provenance.commit === scope.commit
	)
}
