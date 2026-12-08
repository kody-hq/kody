import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestLineage } from '@kody-internal/shared/request-context.ts'
import {
	createDynamicCallableWorkflow,
	dynamicCallableWorkflowsBindingName,
	findWorkflowRunByIdempotencyKey,
	type PackageWorkflowCreateResult,
} from '#worker/package-runtime/package-workflows.ts'
import {
	isDeadTerminalWorkflowStatus,
	terminalWorkflowStatusValues,
} from '#worker/package-runtime/workflow-statuses.ts'
import { findWorkflowProjectionByBindingIdempotencyKey } from '#worker/run-records/service.ts'
import { creatingWorkflowProjectionStatus } from '#worker/run-records/workflow-projection.ts'

type DurableEscalationHandle = {
	status: 'dispatched'
	workflow_id: string
	workflow_name: string
	idempotency_key: string
	run_status: string | null
	message: string
}

export type DurableDispatchOutcome =
	| { kind: 'dispatched'; handle: DurableEscalationHandle }
	/**
	 * Preserve the original thrown value (including EntitlementLimitError) so
	 * callers can rethrow without stripping the cause chain that toApiError
	 * needs for entitlement_limit. Do not stringify here.
	 */
	| { kind: 'failed'; error: unknown }

/**
 * Workflow projection statuses that mean a durable dispatch is already underway.
 * Defined as the complement of terminal statuses so the set stays aligned with
 * createDynamicCallableWorkflow: active Cloudflare statuses plus any
 * transitional RunLog projection status written before the instance is queued
 * (today that transitional value is `creating`). New pre-active statuses are
 * covered automatically. This lookup excludes terminal runs; dispatch can
 * still replay a completed run unless `rerunComplete` is set.
 */
const alreadyDispatchedWorkflowStatusExclusion = terminalWorkflowStatusValues

const terminalDurableEscalationStatuses = new Set<string>(
	alreadyDispatchedWorkflowStatusExclusion,
)

/**
 * Compose a workflow projection idempotency key that is always scoped to the
 * same acting `userId` used for RunLog lookup/create. Callers pass
 * operation-specific parts only; they must not invent a key under a different
 * identity.
 */
export function buildCallerScopedIdempotencyKey(input: {
	userId: OwnerId
	parts: ReadonlyArray<string>
}) {
	const userId = input.userId.trim()
	if (!userId) {
		throw new Error('Durable escalation userId must not be empty.')
	}
	const parts = input.parts.map((part) => part.trim()).filter(Boolean)
	if (parts.length === 0) {
		throw new Error(
			'Durable escalation requires at least one idempotency part.',
		)
	}
	return [userId, ...parts].join(':')
}

function createDispatchedHandle(input: {
	workflow: PackageWorkflowCreateResult
	idempotencyKey: string
}): DurableEscalationHandle {
	return {
		status: 'dispatched',
		workflow_id: input.workflow.id,
		workflow_name: input.workflow.workflow_name,
		idempotency_key: input.idempotencyKey,
		run_status: input.workflow.status ?? null,
		message:
			'Work was dispatched to a durable workflow. Poll with packageRunResult({ workflow_id }) until the run is terminal; do not retry the same operation while the run is active.',
	}
}

async function findAlreadyDispatchedWorkflowRunByIdempotencyKey(input: {
	env: Pick<Env, 'RUN_LOG'>
	userId: OwnerId
	idempotencyKey: string
}): Promise<{
	id: string
	workflowName: string
	idempotencyKey: string
	status: string | null
} | null> {
	const trimmedKey = input.idempotencyKey.trim()
	if (!trimmedKey) return null
	const env = input.env as Env

	// Non-creating RunLog idempotency reader (active/terminal replay).
	const existing = await findWorkflowRunByIdempotencyKey({
		env,
		userId: input.userId,
		idempotencyKey: trimmedKey,
		bindingName: dynamicCallableWorkflowsBindingName,
	})
	if (existing) {
		const status = existing.status ?? ''
		if (!terminalDurableEscalationStatuses.has(status)) {
			return {
				id: existing.id,
				workflowName: existing.workflowName,
				idempotencyKey: existing.idempotencyKey,
				status: existing.status,
			}
		}
	}

	// Creating placeholders are excluded from the non-creating idempotency
	// reader; use the exact binding+idempotency lookup that includes `creating`.
	const match = await findWorkflowProjectionByBindingIdempotencyKey({
		env,
		userId: input.userId,
		bindingName: dynamicCallableWorkflowsBindingName,
		idempotencyKey: trimmedKey,
	})
	if (!match) return null
	const status = match.status ?? ''
	// Exact lookup includes creating; terminal rows fall through to create()
	// single-flight / fail-closed handling.
	if (
		status !== creatingWorkflowProjectionStatus &&
		terminalDurableEscalationStatuses.has(status)
	) {
		return null
	}
	return {
		id: match.id,
		workflowName: match.workflowName,
		idempotencyKey: match.idempotencyKey,
		status: match.status,
	}
}

type DurableDispatchInput = {
	env: Pick<Env, 'APP_DB' | 'DYNAMIC_CALLABLE_WORKFLOWS' | 'RUN_LOG'>
	userId: OwnerId
	userEmail?: string | null
	/** The run that dispatches; the durable workflow inherits it. */
	lineage: RequestLineage
	/**
	 * Operation-specific key segments (not including userId). The helper
	 * prefixes `userId` so RunLog projection dedupe stays aligned with scope.
	 */
	idempotencyParts: ReadonlyArray<string>
	workflowName: string
	packageContext?: {
		packageId: string
		kodyId: string
		sourceId?: string | null
	} | null
	/** Package commit the operation targets; recorded on the workflow run. */
	enqueuedCommit?: string | null
	durableCode: string
	durableParams?: Record<string, unknown>
	rerunComplete?: boolean
}

type SkippedReconcileDispatch = {
	kind: 'skipped'
	reason: 'active_publish' | 'failed_publish' | 'already_published'
}

/**
 * Create or reuse the durable workflow for one operation, keyed by
 * `idempotencyParts` scoped to `userId`. Never throws; failures return
 * `kind: 'failed'`. An active run for the key is returned. An explicit dispatch
 * replaces a dead terminal run, and `rerunComplete` also replaces a completed
 * one. Reconcile mode instead skips while a publish is active, after a failed
 * run, or when the commit is already published.
 */
export function dispatchDurableRun(
	input: DurableDispatchInput & { reconcile: true },
): Promise<DurableDispatchOutcome | SkippedReconcileDispatch>
export function dispatchDurableRun(
	input: DurableDispatchInput,
): Promise<DurableDispatchOutcome>
export async function dispatchDurableRun(
	input: DurableDispatchInput & { reconcile?: true },
): Promise<DurableDispatchOutcome | SkippedReconcileDispatch> {
	let idempotencyKey: string
	try {
		idempotencyKey = buildCallerScopedIdempotencyKey({
			userId: input.userId,
			parts: input.idempotencyParts,
		})
	} catch (error) {
		return {
			kind: 'failed',
			error,
		}
	}

	try {
		const existing = input.reconcile
			? null
			: await findAlreadyDispatchedWorkflowRunByIdempotencyKey({
					env: input.env as Env,
					userId: input.userId,
					idempotencyKey,
				})
		if (existing) {
			return {
				kind: 'dispatched',
				handle: {
					status: 'dispatched',
					workflow_id: existing.id,
					workflow_name: existing.workflowName,
					idempotency_key: existing.idempotencyKey,
					run_status: existing.status,
					message:
						'An active durable run already exists for this idempotency key. Poll with packageRunResult({ workflow_id }) until the run is terminal; do not create another run.',
				},
			}
		}

		const createBody = {
			workflowName: input.workflowName,
			idempotencyKey,
			code: input.durableCode,
			params: input.durableParams,
		}
		const mustRerun = (status: string | null | undefined) =>
			(!input.reconcile && isDeadTerminalWorkflowStatus(status)) ||
			(input.rerunComplete === true && status === 'complete')
		let workflow = await createDynamicCallableWorkflow({
			env: input.env,
			userId: input.userId,
			userEmail: input.userEmail,
			packageContext: input.packageContext ?? null,
			enqueuedCommit: input.enqueuedCommit ?? null,
			body: createBody,
			lineage: input.lineage,
		})
		if (!workflow.skippedPublishedCommit && mustRerun(workflow.status)) {
			const replaced = workflow
			workflow = await createDynamicCallableWorkflow({
				env: input.env,
				userId: input.userId,
				userEmail: input.userEmail,
				packageContext: input.packageContext ?? null,
				enqueuedCommit: input.enqueuedCommit ?? null,
				body: createBody,
				lineage: input.lineage,
				rerunOf: replaced.id,
			})
			if (!workflow.skippedPublishedCommit && mustRerun(workflow.status)) {
				return {
					kind: 'failed',
					error: new Error(
						`A previous durable run "${replaced.id}" for this operation ended with status "${replaced.status}", and its re-dispatched run "${workflow.id}" ended with status "${workflow.status}".`,
					),
				}
			}
		}
		if (input.reconcile) {
			if (workflow.skippedPublishedCommit) {
				return { kind: 'skipped', reason: 'already_published' }
			}
			if (workflow.skippedActivePublish) {
				return { kind: 'skipped', reason: 'active_publish' }
			}
			if (isDeadTerminalWorkflowStatus(workflow.status)) {
				return { kind: 'skipped', reason: 'failed_publish' }
			}
		}
		return {
			kind: 'dispatched',
			handle: createDispatchedHandle({ workflow, idempotencyKey }),
		}
	} catch (error) {
		return {
			kind: 'failed',
			error,
		}
	}
}
