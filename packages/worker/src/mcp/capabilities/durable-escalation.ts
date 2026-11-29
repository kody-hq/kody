import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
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

export type DurableEscalationHandle = {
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
export const alreadyDispatchedWorkflowStatusExclusion =
	terminalWorkflowStatusValues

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

export const findAlreadyDispatchedWorkflowRunByIdempotencyKey: (input: {
	env: Pick<Env, 'RUN_LOG'>
	userId: OwnerId
	idempotencyKey: string
}) => Effect.Effect<
	{
		id: string
		workflowName: string
		idempotencyKey: string
		status: string | null
	} | null,
	unknown
> = Effect.fn(
	'durable-escalation.findAlreadyDispatchedWorkflowRunByIdempotencyKey',
)(function* (input: {
	env: Pick<Env, 'RUN_LOG'>
	userId: OwnerId
	idempotencyKey: string
}) {
	const trimmedKey = input.idempotencyKey.trim()
	if (!trimmedKey) return null
	const env = input.env as Env

	// Non-creating RunLog idempotency reader (active/terminal replay).
	const existing = yield* legacy('findWorkflowRunByIdempotencyKey', () =>
		findWorkflowRunByIdempotencyKey({
			env,
			userId: input.userId,
			idempotencyKey: trimmedKey,
			bindingName: dynamicCallableWorkflowsBindingName,
		}),
	)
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
	const match = yield* legacy(
		'findWorkflowProjectionByBindingIdempotencyKey',
		() =>
			findWorkflowProjectionByBindingIdempotencyKey({
				env,
				userId: input.userId,
				bindingName: dynamicCallableWorkflowsBindingName,
				idempotencyKey: trimmedKey,
			}),
	)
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
})

/**
 * Create the durable Cloudflare Workflow for one operation and return its
 * handle. This is the only way the operation runs: there is no inline attempt
 * in the calling request. Never throws.
 *
 * Idempotency is always caller-scoped: `idempotencyParts` are joined with the
 * same `userId` used for RunLog projection lookup/create, so keys cannot
 * silently disagree with projection ownership. An active run for the key is
 * returned instead of a second one. A dead terminal run (errored, terminated,
 * cancelled) is replaced by a fresh run derived from its id; set
 * `rerunComplete` when a complete run must not be replayed either (its result
 * depends on server state that may have changed since).
 */
export const dispatchDurableRun: (input: {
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
}) => Effect.Effect<DurableDispatchOutcome, unknown> = Effect.fn(
	'durable-escalation.dispatchDurableRun',
)(function* (input: {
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
}) {
	let idempotencyKey: string
	{
		const tryExit = yield* Effect.exit(
			Effect.gen(function* () {
				idempotencyKey = buildCallerScopedIdempotencyKey({
					userId: input.userId,
					parts: input.idempotencyParts,
				})
			}),
		)
		if (Exit.isFailure(tryExit)) {
			if (Cause.hasInterrupts(tryExit.cause))
				return yield* Effect.failCause(tryExit.cause)
			const error = Cause.squash(tryExit.cause)

			return {
				kind: 'failed',
				error,
			}
		}
	}

	{
		const tryExit = yield* Effect.exit(
			Effect.gen(function* (): Effect.fn.Return<
				DurableDispatchOutcome,
				unknown
			> {
				const existing =
					yield* findAlreadyDispatchedWorkflowRunByIdempotencyKey({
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
					isDeadTerminalWorkflowStatus(status) ||
					(input.rerunComplete === true && status === 'complete')
				let workflow = yield* legacy('createDynamicCallableWorkflow', () =>
					createDynamicCallableWorkflow({
						env: input.env,
						userId: input.userId,
						userEmail: input.userEmail,
						packageContext: input.packageContext ?? null,
						enqueuedCommit: input.enqueuedCommit ?? null,
						body: createBody,
						lineage: input.lineage,
					}),
				)
				if (mustRerun(workflow.status)) {
					const replaced = workflow
					workflow = yield* legacy('createDynamicCallableWorkflow', () =>
						createDynamicCallableWorkflow({
							env: input.env,
							userId: input.userId,
							userEmail: input.userEmail,
							packageContext: input.packageContext ?? null,
							enqueuedCommit: input.enqueuedCommit ?? null,
							body: createBody,
							lineage: input.lineage,
							rerunOf: replaced.id,
						}),
					)
					if (mustRerun(workflow.status)) {
						return {
							kind: 'failed',
							error: new Error(
								`A previous durable run "${replaced.id}" for this operation ended with status "${replaced.status}", and its re-dispatched run "${workflow.id}" ended with status "${workflow.status}".`,
							),
						}
					}
				}
				return {
					kind: 'dispatched',
					handle: createDispatchedHandle({ workflow, idempotencyKey }),
				}
			}),
		)
		if (Exit.isFailure(tryExit)) {
			if (Cause.hasInterrupts(tryExit.cause))
				return yield* Effect.failCause(tryExit.cause)
			const error = Cause.squash(tryExit.cause)

			return {
				kind: 'failed',
				error,
			}
		} else {
			return tryExit.value
		}
	}
})
