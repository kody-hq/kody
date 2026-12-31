import type { OrgHostClient } from '../org-host/loader.ts'
import { narrowStoredRole } from '#worker/orgs/admin-role-rules.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { recordServerTiming } from '#worker/request-context.ts'
import {
	type AutomationExecution,
	getAutomationExecutionSchema,
	parseAutomationExecution,
} from '#worker/execution-contexts/automation-execution-schema.ts'
import { isoTimestampDayKey } from '@kody-internal/shared/date-keys.ts'
import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import {
	toJsonSafeValue,
	type JsonValue,
} from '@kody-internal/shared/json-safe-value.ts'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	isDeadlineExceededError,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { isCloudflareOpaqueInternalErrorMessage } from '#worker/cloudflare-opaque-internal-error.ts'
import * as Sentry from '@sentry/cloudflare'
import { z } from 'zod'
import {
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep,
} from 'cloudflare:workers'
import { NonRetryableError } from 'cloudflare:workflows'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { withPackageAppAdmissionWrites } from './package-app-admission-writes.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	backgroundExecutorTimeoutMs,
	mcpTaskWorkflowTimeoutSeconds,
} from '#mcp/executor-budgets.ts'
import {
	dispatchMcpTaskWorkflow,
	type McpTaskWorkflowPayload,
} from '#mcp/tasks/workflow.ts'
import type {
	OrgRole,
	RequestLineage,
} from '@kody-internal/shared/request-context.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import {
	parseRequestLineage,
	type RequestSource,
} from '#worker/request-context/request-context.ts'
import {
	readPreExecutionPackageInvocationInfrastructureCode,
	readRetryablePackageInvocationInfrastructureCode,
} from '#worker/package-invocations/admin-package-subscriptions.ts'
import { invokePackageExport } from '#worker/package-invocations/service.ts'
import { sourceRevisionChangedErrorCode } from '#worker/package-invocations/common.ts'
import {
	getEntitySourceByIdForUser,
	markEntitySourcePendingExternalReconcile,
} from '#worker/repo/entity-sources.ts'
import {
	isReconcileLineage,
	reconciledPushPublishWorkflowCode,
	reconciledPushPublishWorkflowName,
} from '#worker/jobs/reconciled-push-publish.constants.ts'
import { publishBuildContextRunDeadlineMs } from '#worker/publish-offload/policy.ts'
import { isPublishConcurrencyCallerMessage } from '#worker/repo/publish-concurrency-caller-error.ts'
import {
	isMcpCallerError,
	McpCallerError,
} from '#worker/errors/caller-error.ts'
import { isRetryableD1StorageUnavailabilityError } from '#worker/d1-retry.ts'
import { packageWorkflowInvocationSource } from './package-invocation-sources.ts'
import {
	getSavedPackageById,
	resolveSavedPackageRef,
} from '#worker/package-registry/repo.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
import { isEntitlementLimitError } from '#worker/entitlements/errors.ts'
import { assertWithinEntitlement } from '#worker/entitlements/service.ts'
import { resolveBackgroundMcpUser } from '#worker/identity/background-mcp-user.ts'
import {
	AccountSuspendedError,
	accountSuspendedErrorCode,
	isAccountSuspendedError,
} from '#worker/account/account-suspension.ts'
import {
	recordUsage,
	usageErrorNameFromUnknown,
} from '#worker/usage/record-usage.ts'
import {
	runStartedByClientFromCredentialKind,
	normalizeRunStartedBy,
} from '#worker/run-records/run-started-by.ts'
import {
	isPublishComputeLimitMessage,
	isPublishUserComputeLimitFailure,
	publishComputeLimitCauseMessage,
	publishOutsideCloudAdvice,
} from '#worker/repo/isolated-runner-limit-message.ts'
import {
	beginRunRecord,
	closeStoppedWorkflowAttemptRuns,
	ensureRunRecordStarted,
	readWorkflowStepExternalWrites,
	deleteWorkflowProjectionIfCreating,
	findWorkflowProjectionByIdempotencyKey,
	finishRunRecord,
	getWorkflowProjection,
	listWorkflowProjections,
	reserveWorkflowProjectionSlot,
	updateRunErrorTriage,
	upsertWorkflowProjection,
	type WorkflowProjectionRecord,
	setWorkflowProjectionProgress,
	type WorkflowProjectionUpsertInput,
} from '#worker/run-records/service.ts'
import {
	classifyPublishWorkflowConflict,
	writePublishWorkflowResult,
	type PublishDeduplicatedResult,
} from './publish-workflow-conflict.ts'
import type { McpProgressUpdate } from '#mcp/progress.ts'
import {
	durablePackageCheckWorkflowCode,
	packageCheckWorkflowName,
	packageRunWorkflowNames,
} from './package-check-run.constants.ts'
import {
	creatingWorkflowProjectionStatus,
	decodeWorkflowProjectionCursor,
	encodeWorkflowProjectionCursor,
	isAfterWorkflowProjectionCursor,
	isWorkflowBindingName,
	parseWorkflowProjectionSourceRevision,
	workflowProjectionReservationStatuses,
	type WorkflowBindingName,
	type WorkflowProjectionProgress,
	type WorkflowSourceRevisionPolicy,
} from '#worker/run-records/workflow-projection.ts'
import {
	runRecordMaxPageSize,
	type RunRecordHandle,
} from '#worker/run-records/types.ts'
import { alertWorkflowFailedAfterSideEffect } from './workflow-effect-alert.ts'
import {
	getDurableObjectIsolateResourceLimitResetMessage,
	isTransientDurableObjectResetError,
} from '#worker/durable-object-reset-retry.ts'
import { UserCodeError } from '#worker/user-code-error.ts'
import { inlineWorkflowNameFallback } from '#universal/workflow-display.ts'
import {
	activeWorkflowStatusValues,
	terminalWorkflowStatusValues,
	workflowStatusRefreshTtlMs,
	type WorkflowRunStatus,
	terminalInlineWorkflowErrorPrefix,
} from './workflow-statuses.ts'
import {
	workflowRunFailureFromEngine,
	failedAfterSideEffectErrorCode,
	workflowRunFailureFromError,
	workflowStatusWriteFromEngine,
	type WorkflowRunStatusWrite,
} from './workflow-run-failure.ts'
import { applyDynamicWorkflowSentryScope } from './package-workflows-sentry.ts'
import {
	compactDurablePublishResult,
	durablePublishFailedOnPlatform,
	durablePublishRefusalReason,
	describeDurablePublishState,
	isDurablePublishWorkflowCode,
} from './durable-publish-result.ts'

/** Persisted on every RunLog workflow projection for this binding. */
export const dynamicCallableWorkflowsBindingName =
	'DYNAMIC_CALLABLE_WORKFLOWS' satisfies WorkflowBindingName

function normalizeWorkflowBindingName(value: string | null | undefined) {
	const trimmed = value?.trim() || dynamicCallableWorkflowsBindingName
	if (!isWorkflowBindingName(trimmed)) {
		throw new Error(`Unsupported workflow binding name "${trimmed}".`)
	}
	return trimmed
}

export type PackageWorkflowParams = Record<string, unknown>

type WorkflowCreateBaseInput = {
	workflowName?: string
	runAt?: string | Date
	idempotencyKey?: string
	params?: PackageWorkflowParams
	/**
	 * The step is safe to run again from the start after it made an external
	 * write. Default false: a step that fails after a recorded write fails the run
	 * (`failed_after_side_effect`) instead of retrying.
	 */
	safeToRepeat?: boolean
}

export type PackageWorkflowCreateInput = WorkflowCreateBaseInput &
	(
		| {
				exportName: string
				packageId?: string
				/**
				 * `latest` (default): each attempt runs the package's published
				 * revision when that attempt starts. `pinned`: each attempt must run
				 * the commit resolved at enqueue, or it refuses to run.
				 */
				sourceRevision?: WorkflowSourceRevisionPolicy
				/** Execution-context routing for each step (flagged). */
				execution?: unknown
				code?: never
		  }
		| {
				code: string
				exportName?: never
				packageId?: never
				sourceRevision?: never
				execution?: never
		  }
	)

export type PackageWorkflowCreateResult = {
	ok: true
	id: string
	workflow_name: string
	source_type: 'package' | 'inline'
	package_id?: string | null
	export_name?: string | null
	run_at: string
	plan_date: string | null
	/** Package workflows: the published commit resolved at enqueue. */
	enqueued_commit?: string | null
	/** Package workflows: `latest` or `pinned` (see `sourceRevision`). */
	source_revision?: WorkflowSourceRevisionPolicy | null
	status?: string
	skippedActivePublish?: true
	skippedPublishedCommit?: true
}

export type DynamicCallableWorkflowPayload =
	| {
			version: 2
			sourceType: 'package'
			userId: OwnerId
			packageId: string
			kodyId: string
			sourceId: string
			workflowName: string
			exportName: string
			idempotencyKey: string
			runAt: string
			planDate: string | null
			params?: PackageWorkflowParams
			lineage: RequestLineage
			/**
			 * Published commit resolved at enqueue. Absent on instances queued
			 * before enqueue provenance existed (and when nothing was published).
			 */
			enqueuedCommit?: string
			/** Absent means `latest`. */
			sourceRevision?: 'pinned'
			/** Where each step runs (execution contexts); absent is Kody cloud. */
			execution?: AutomationExecution
			/** Absent means a step that fails after an external write does not retry. */
			safeToRepeat?: true
	  }
	| {
			version: 3
			sourceType: 'inline'
			userId: OwnerId
			packageContext: {
				packageId: string
				kodyId: string
				sourceId?: string | null
			} | null
			workflowName: string
			code: string
			idempotencyKey: string
			runAt: string
			planDate: string | null
			params?: PackageWorkflowParams
			lineage: RequestLineage
			/** Package commit the launching operation targets (for example a publish). */
			enqueuedCommit?: string
			/** Absent means a step that fails after an external write does not retry. */
			safeToRepeat?: true
	  }

/** The payload fields a run projection or instance id reads; no lineage. */
type WorkflowPayloadFields =
	DynamicCallableWorkflowPayload extends infer Payload
		? Payload extends unknown
			? Omit<Payload, 'lineage'>
			: never
		: never

export type WorkflowRunInspection = {
	isPackageBuild?: boolean
	id: string
	userId: OwnerId
	bindingName: WorkflowBindingName
	sourceType: 'package' | 'inline'
	packageId: string | null
	kodyId: string | null
	sourceId: string | null
	workflowName: string
	exportName: string | null
	idempotencyKey: string
	runAt: string
	planDate: string | null
	status: WorkflowRunStatus | null
	createdAt: string
	updatedAt: string
	completedAt: string | null
	lastError: string | null
	retryHint: string | null
	enqueuedCommit: string | null
	sourceRevision: WorkflowSourceRevisionPolicy | null
	progress: WorkflowProjectionProgress | null
}

function resolveWorkflowEngineBinding(
	env: Pick<Env, 'DYNAMIC_CALLABLE_WORKFLOWS'>,
	bindingName: WorkflowBindingName,
): Workflow<DynamicCallableWorkflowPayload> {
	switch (bindingName) {
		case 'DYNAMIC_CALLABLE_WORKFLOWS': {
			if (!env.DYNAMIC_CALLABLE_WORKFLOWS) {
				throw new Error('Missing DYNAMIC_CALLABLE_WORKFLOWS binding.')
			}
			return env.DYNAMIC_CALLABLE_WORKFLOWS
		}
		default: {
			const exhaustive: never = bindingName
			throw new Error(`Unsupported workflow binding: ${String(exhaustive)}`)
		}
	}
}

type WorkflowStepDoConfig = {
	retries?: {
		limit: number
		delay: string | number
		backoff?: string
	}
	timeout?: string | number
}

const workflowStepRetryLimit = 3

const workflowStepDoConfig: WorkflowStepDoConfig = {
	retries: {
		limit: workflowStepRetryLimit,
		delay: '30 seconds',
		backoff: 'exponential',
	},
	// One minute over `backgroundExecutorTimeoutMs`, the sandbox budget for
	// workflow-invoked exports and inline code, so the step records the
	// sandbox's own timeout and run-record finish instead of being cut by the
	// engine mid-write.
	timeout: '6 minutes',
}

/**
 * Cloudflare Workflows pass this into `step.do` callbacks. `attempt` is
 * 1-indexed; with `retries.limit` N the engine may run attempts 1..N+1.
 */
type WorkflowStepAttemptContext = {
	attempt: number
}

type DynamicCallableWorkflowStep = {
	do(
		name: string,
		config: WorkflowStepDoConfig,
		callback: (ctx?: WorkflowStepAttemptContext) => Promise<JsonValue>,
	): Promise<JsonValue>
}

const workflowStepWillRetryTriageNote =
	'auto-ignored: durable workflow step will retry'

function workflowStepWillRetry(attempt: number | undefined) {
	// Only auto-ignore when Cloudflare passed a step attempt. Attempts
	// 1..limit fail and retry; attempt limit+1 is the last try. Missing
	// attempt (unit tests / older engines) stays an open error.
	if (attempt == null || !Number.isFinite(attempt) || attempt < 1) {
		return false
	}
	return attempt <= workflowStepRetryLimit
}

function attemptWillRetry(
	error: unknown,
	stepCtx: WorkflowStepAttemptContext | undefined,
) {
	if (isAccountSuspendedError(error) || isNonRetryableError(error)) return false
	return workflowStepWillRetry(stepCtx?.attempt)
}

/** Name of the one retryable step that runs package or inline workflow code. */
function workflowInvokeStepName(payload: DynamicCallableWorkflowPayload) {
	return payload.sourceType === 'package'
		? 'invoke saved package workflow export'
		: 'execute inline workflow code'
}

function isPublishWorkflow(payload: DynamicCallableWorkflowPayload) {
	return payload.workflowName === 'packagePublishExternalPush'
}

function isPackageCheckWorkflow(
	payload: DynamicCallableWorkflowPayload,
): payload is Extract<
	DynamicCallableWorkflowPayload,
	{ sourceType: 'inline' }
> {
	return (
		payload.sourceType === 'inline' &&
		payload.workflowName === packageCheckWorkflowName &&
		payload.code === durablePackageCheckWorkflowCode
	)
}

function isReconciledPushPublishWorkflow(
	payload: DynamicCallableWorkflowPayload,
): payload is Extract<
	DynamicCallableWorkflowPayload,
	{ sourceType: 'inline' }
> {
	return (
		payload.sourceType === 'inline' &&
		payload.workflowName === reconciledPushPublishWorkflowName &&
		payload.code === reconciledPushPublishWorkflowCode &&
		isReconcileLineage(payload.lineage)
	)
}

function shouldSuggestOffloadingPublish(
	payload: DynamicCallableWorkflowPayload,
) {
	return isPublishWorkflow(payload) && !payload.params?.['publish_build_id']
}

function isPublishComputeFailure(
	payload: DynamicCallableWorkflowPayload,
	error: unknown,
) {
	if (!shouldSuggestOffloadingPublish(payload)) return false
	const message = getErrorMessage(error)
	if (message.includes(publishOutsideCloudAdvice())) return false
	return /timed out|CPU time|memory limit|compute limit/i.test(message)
}

/** Sits past the routed context run's own deadline, so that one reports. */
const publishRouteStepDoConfig: WorkflowStepDoConfig = {
	retries: { limit: 0, delay: '30 seconds' },
	timeout: publishBuildContextRunDeadlineMs + 60_000,
}

const reconciledPushPublishStepDoConfig: WorkflowStepDoConfig = {
	retries: { limit: 0, delay: '30 seconds' },
	timeout: '10 minutes',
}

const packageWorkflowTokenId = 'internal:package-workflows'

/**
 * The starter's stored role is a snapshot from enqueue time, so each step
 * re-reads their live membership (like jobs and enablements): a starter who
 * lost access to the org runs nothing, and a demoted one never exceeds their
 * current role.
 */
async function workflowRequestSource(
	db: D1Database,
	payload: DynamicCallableWorkflowPayload,
): Promise<RequestSource> {
	const lineage = payload.lineage
	const actorId = lineage.actor ? String(lineage.actor.userId) : null
	const orgId = String(payload.userId)
	// Legacy equal-id personal orgs are owned by the person themself, and a
	// lineage from another org carries no role here (inheritedMembership).
	// Remove when: every secret credential row has a stored placement (null placements backfilled).
	if (
		!actorId ||
		actorId === orgId ||
		String(lineage.credential.orgId) !== orgId
	) {
		return { kind: 'inherited', lineage }
	}
	const binding = await loadLiveOrgBindingForOrg(db, actorId, orgId)
	if (!binding) {
		throw ownerOutcomeWorkflowStepError(
			`Workflow "${payload.workflowName}" cannot run: the person who started it no longer has access to its organization.`,
		)
	}
	return {
		kind: 'inherited',
		lineage: {
			...lineage,
			membership: liveStarterMembership(lineage.membership, binding.role),
		},
	}
}

/** The stored role narrowed to the live one; never raised above enqueue time. */
function liveStarterMembership(
	stored: RequestLineage['membership'],
	liveRole: OrgRole | null,
): RequestLineage['membership'] {
	if (!stored) return stored
	const role = narrowStoredRole(stored.role, liveRole)
	if (!role) return null
	return role === stored.role ? stored : { role }
}

/** Person + client from the starter lineage. */
function workflowStartedBy(
	payload: Pick<DynamicCallableWorkflowPayload, 'lineage'>,
) {
	const lineage = payload.lineage
	return normalizeRunStartedBy({
		userId: lineage.actor?.userId ?? null,
		username: lineage.actor?.username ?? null,
		client: runStartedByClientFromCredentialKind(lineage.credential.kind),
		label: null,
	})
}
const maxPackageWorkflowParamsJsonBytes = 16 * 1024

const knownWorkflowStatusValues = [
	...activeWorkflowStatusValues,
	...terminalWorkflowStatusValues,
] as const
const activeWorkflowStatuses = new Set<string>(activeWorkflowStatusValues)
const terminalWorkflowStatuses = new Set<string>(terminalWorkflowStatusValues)
const knownWorkflowStatuses = new Set<string>(knownWorkflowStatusValues)

function getWorkflowInvocationErrorMessage(response: {
	status: number
	body: unknown
}) {
	const body = response.body
	const error =
		body && typeof body === 'object'
			? (body as Record<string, unknown>)['error']
			: null
	const message =
		error && typeof error === 'object'
			? (error as Record<string, unknown>)['message']
			: null
	return typeof message === 'string' && message.trim()
		? message
		: `Package workflow export failed with HTTP ${response.status}.`
}

function readWorkflowInvocationErrorCode(response: {
	status: number
	body: unknown
}) {
	const body = response.body
	if (!body || typeof body !== 'object' || Array.isArray(body)) return null
	const error = (body as Record<string, unknown>)['error']
	if (!error || typeof error !== 'object' || Array.isArray(error)) return null
	const code = (error as Record<string, unknown>)['code']
	return typeof code === 'string' && code.trim() ? code : null
}

function readWorkflowInvocationLogs(body: Record<string, unknown>) {
	const logs = body['logs']
	return Array.isArray(logs)
		? logs.filter((line): line is string => typeof line === 'string')
		: undefined
}

// Sandbox throws are HTTP 500 `execution_failed`; client mistakes are 4xx.
// Known infrastructure codes and other 5xx/unexpected statuses stay plain Errors.
function isPackageWorkflowUserCodeFailure(response: {
	status: number
	body: Record<string, unknown>
}) {
	if (readRetryablePackageInvocationInfrastructureCode(response)) return false
	if (readPreExecutionPackageInvocationInfrastructureCode(response)) {
		return false
	}
	if (readWorkflowInvocationErrorCode(response) === 'execution_failed') {
		return true
	}
	return response.status >= 400 && response.status < 500
}

function throwWorkflowInvocationFailure(response: {
	status: number
	body: Record<string, unknown>
}): never {
	const message = getWorkflowInvocationErrorMessage(response)
	if (isPackageWorkflowUserCodeFailure(response)) {
		throw new UserCodeError(message)
	}
	throw new Error(message)
}

function isNonRetryableError(error: unknown) {
	return error instanceof NonRetryableError
}

/**
 * Fails the current step with no further attempts. The Workflows engine treats
 * a step failure as terminal only when `error.name === 'NonRetryableError'`
 * (or the message starts with it); errors cross an RPC boundary, so it cannot
 * use `instanceof`. Passing a custom `name` to `NonRetryableError` silently
 * makes the step retryable, so this always keeps the default name.
 */
/**
 * The sandbox reduces a failed publish capability to its message. Recover the
 * host error so a caller mistake (a missing grant, a suspended account) stays
 * an owner outcome, while a platform fault such as authorization_unavailable
 * or a transient D1 failure stays a retryable, reported error.
 */
function durablePublishFailure(
	message: string,
	result: { error?: unknown; capabilityError?: Error },
) {
	const { capabilityError } = result
	if (!capabilityError) return new Error(message, { cause: result.error })
	if (isAccountSuspendedError(capabilityError)) return capabilityError
	if (
		isMcpCallerError(capabilityError) &&
		!isRetryableD1StorageUnavailabilityError(capabilityError)
	) {
		return ownerOutcomeWorkflowStepError(message, capabilityError)
	}
	return new Error(message, { cause: capabilityError })
}

function terminalWorkflowStepError(message: string, cause?: unknown) {
	const error = new NonRetryableError(message)
	if (cause !== undefined) error.cause = cause
	return error
}

/**
 * A terminal step failure that is the owner's outcome, not a platform defect
 * (a moved pinned revision, a refused publish, a suspended owner). The
 * caller-error cause keeps it off Sentry; the run record still shows why.
 */
function ownerOutcomeWorkflowStepError(message: string, cause?: unknown) {
	return terminalWorkflowStepError(
		message,
		new McpCallerError(message, cause === undefined ? undefined : { cause }),
	)
}

function normalizeNonEmptyString(value: string, fieldName: string) {
	const trimmed = value.trim()
	if (!trimmed) {
		throw new Error(`${fieldName} must not be empty.`)
	}
	return trimmed
}

function normalizeOwnerId(value: OwnerId, fieldName: string): OwnerId {
	const trimmed = normalizeNonEmptyString(value, fieldName)
	return trimmed === value ? value : (trimmed as OwnerId)
}

export function normalizeWorkflowExportName(exportName: string) {
	const trimmed = normalizeNonEmptyString(exportName, 'exportName')
	if (trimmed === '.' || trimmed === './') return '.'
	if (trimmed.startsWith('kody:')) return trimmed
	return trimmed.startsWith('./') ? trimmed : `./${trimmed}`
}

function normalizeOptionalWorkflowName(
	workflowName: string | undefined,
	fallback: string,
) {
	return workflowName?.trim() || fallback
}

function normalizeRunAt(runAt: string | Date | undefined) {
	const date =
		runAt === undefined
			? new Date()
			: typeof runAt === 'string'
				? new Date(runAt)
				: runAt
	if (Number.isNaN(date.getTime())) {
		throw new Error('runAt must be a valid date or ISO string.')
	}
	return date.toISOString()
}

function checkWorkflowParamsSize(bytes: number) {
	if (
		!Number.isSafeInteger(bytes) ||
		bytes < 0 ||
		bytes > maxPackageWorkflowParamsJsonBytes
	) {
		throw new Error(
			`workflow params must be ${maxPackageWorkflowParamsJsonBytes} bytes or less when serialized.`,
		)
	}
}

export function normalizePackageWorkflowParams(
	params: PackageWorkflowParams | null | undefined,
) {
	if (params == null) return undefined
	if (typeof params !== 'object' || Array.isArray(params)) {
		throw new Error('workflow params must be a JSON object when provided.')
	}
	const paramsJson = JSON.stringify(params)
	checkWorkflowParamsSize(new TextEncoder().encode(paramsJson).byteLength)
	const normalized = JSON.parse(paramsJson) as unknown
	if (
		!normalized ||
		typeof normalized !== 'object' ||
		Array.isArray(normalized)
	) {
		throw new Error('workflow params must be a JSON object when provided.')
	}
	return normalized as PackageWorkflowParams
}

export async function createPackageWorkflowInstanceId(input: {
	userId: OwnerId
	packageId: string
	workflowName: string
	idempotencyKey: string
	runAt: string | Date
	options?: {
		includeRunAt?: boolean
	}
}) {
	const canonical = canonicalJsonStringify({
		userId: normalizeOwnerId(input.userId, 'userId'),
		packageId: normalizeNonEmptyString(input.packageId, 'packageId'),
		workflowName: normalizeNonEmptyString(input.workflowName, 'workflowName'),
		idempotencyKey: normalizeNonEmptyString(
			input.idempotencyKey,
			'idempotencyKey',
		),
		...(input.options?.includeRunAt === false
			? {}
			: { runAt: normalizeRunAt(input.runAt) }),
	})
	return `pkgwf-${(await sha256Base64Url(canonical)).slice(0, 43)}`
}

export function createPackageWorkflowPlanDate(runAt: string | Date) {
	return isoTimestampDayKey(normalizeRunAt(runAt))
}

function normalizeWorkflowIdempotencyKey(idempotencyKey: string | undefined) {
	if (idempotencyKey !== undefined) {
		return normalizeNonEmptyString(idempotencyKey, 'idempotencyKey')
	}
	return `generated:${crypto.randomUUID()}`
}

function createInlineWorkflowPayload(input: {
	userId: OwnerId
	packageContext?: {
		packageId: string
		kodyId: string
		sourceId?: string | null
	} | null
	workflowName?: string
	code: string
	idempotencyKey?: string
	runAt?: string | Date
	params?: PackageWorkflowParams | null
	planDate?: string | null
	lineage: RequestLineage
	enqueuedCommit?: string | null
	safeToRepeat?: boolean
}): DynamicCallableWorkflowPayload {
	const runAt = normalizeRunAt(input.runAt)
	const idempotencyKey = normalizeWorkflowIdempotencyKey(input.idempotencyKey)
	const params = normalizePackageWorkflowParams(input.params)
	const packageContext = input.packageContext ?? null
	const enqueuedCommit = packageContext
		? input.enqueuedCommit?.trim() || null
		: null
	return {
		version: 3,
		sourceType: 'inline',
		userId: normalizeOwnerId(input.userId, 'userId'),
		packageContext,
		...(enqueuedCommit ? { enqueuedCommit } : {}),
		workflowName: normalizeOptionalWorkflowName(
			input.workflowName,
			inlineWorkflowNameFallback,
		),
		code: normalizeNonEmptyString(input.code, 'code'),
		idempotencyKey,
		runAt,
		planDate: input.planDate?.trim() || createPackageWorkflowPlanDate(runAt),
		...(params === undefined ? {} : { params }),
		lineage: input.lineage,
		...(input.safeToRepeat ? { safeToRepeat: true as const } : {}),
	}
}

function createDynamicPackageWorkflowPayload(input: {
	userId: OwnerId
	packageId: string
	kodyId: string
	sourceId: string
	workflowName?: string
	exportName: string
	idempotencyKey?: string
	runAt?: string | Date
	params?: PackageWorkflowParams | null
	planDate?: string | null
	lineage: RequestLineage
	enqueuedCommit?: string | null
	sourceRevision?: WorkflowSourceRevisionPolicy | null
	execution?: AutomationExecution | null
	safeToRepeat?: boolean
}): DynamicCallableWorkflowPayload {
	const runAt = normalizeRunAt(input.runAt)
	const idempotencyKey = normalizeWorkflowIdempotencyKey(input.idempotencyKey)
	const params = normalizePackageWorkflowParams(input.params)
	const enqueuedCommit = input.enqueuedCommit?.trim() || null
	const pinned = input.sourceRevision === 'pinned'
	if (pinned && !enqueuedCommit) {
		throw new Error(
			'Package workflow payload is pinned but has no enqueued commit.',
		)
	}
	const workflowName = normalizeNonEmptyString(
		normalizeOptionalWorkflowName(input.workflowName, input.exportName),
		'workflowName',
	)
	return {
		version: 2,
		sourceType: 'package',
		userId: normalizeOwnerId(input.userId, 'userId'),
		packageId: normalizeNonEmptyString(input.packageId, 'packageId'),
		kodyId: normalizeNonEmptyString(input.kodyId, 'kodyId'),
		sourceId: normalizeNonEmptyString(input.sourceId, 'sourceId'),
		workflowName,
		exportName: normalizeWorkflowExportName(input.exportName),
		idempotencyKey,
		runAt,
		planDate: input.planDate?.trim() || createPackageWorkflowPlanDate(runAt),
		...(params === undefined ? {} : { params }),
		lineage: input.lineage,
		...(enqueuedCommit ? { enqueuedCommit } : {}),
		...(pinned ? { sourceRevision: 'pinned' as const } : {}),
		...(input.execution ? { execution: input.execution } : {}),
		...(input.safeToRepeat ? { safeToRepeat: true as const } : {}),
	}
}

function validateDynamicCallableWorkflowPayload(
	input: unknown,
): DynamicCallableWorkflowPayload {
	if (!input || typeof input !== 'object' || Array.isArray(input)) {
		throw new Error('Dynamic callable workflow payload must be an object.')
	}
	const record = input as Record<string, unknown>
	const sourceType = record['sourceType']
	const params = normalizePackageWorkflowParams(
		record['params'] as PackageWorkflowParams | null | undefined,
	)
	const lineage = parseRequestLineage(record['lineage'])
	if (!lineage) {
		throw new Error('Dynamic callable workflow payload has no request lineage.')
	}
	if (sourceType === 'inline') {
		if (record['version'] !== 3) {
			throw new Error('Inline workflow payload version must be 3.')
		}
		const rawPackageContext = record['packageContext']
		if (
			rawPackageContext !== null &&
			(!rawPackageContext ||
				typeof rawPackageContext !== 'object' ||
				Array.isArray(rawPackageContext))
		) {
			throw new Error(
				'Inline workflow payload packageContext must be an object or null.',
			)
		}
		const packageContext = rawPackageContext
			? {
					packageId: normalizeNonEmptyString(
						String(
							(rawPackageContext as Record<string, unknown>)['packageId'] ?? '',
						),
						'packageContext.packageId',
					),
					kodyId: normalizeNonEmptyString(
						String(
							(rawPackageContext as Record<string, unknown>)['kodyId'] ?? '',
						),
						'packageContext.kodyId',
					),
					sourceId:
						typeof (rawPackageContext as Record<string, unknown>)[
							'sourceId'
						] === 'string'
							? String(
									(rawPackageContext as Record<string, unknown>)['sourceId'],
								)
							: null,
				}
			: null
		return createInlineWorkflowPayload({
			userId: String(record['userId'] ?? '') as OwnerId,
			packageContext,
			enqueuedCommit:
				typeof record['enqueuedCommit'] === 'string'
					? record['enqueuedCommit']
					: null,
			workflowName:
				typeof record['workflowName'] === 'string'
					? record['workflowName']
					: undefined,
			code: String(record['code'] ?? ''),
			idempotencyKey: String(record['idempotencyKey'] ?? ''),
			runAt: String(record['runAt'] ?? ''),
			params,
			safeToRepeat: record['safeToRepeat'] === true,
			planDate:
				typeof record['planDate'] === 'string' ? record['planDate'] : null,
			lineage,
		})
	}
	if (sourceType === 'package') {
		return createDynamicPackageWorkflowPayload({
			userId: String(record['userId'] ?? '') as OwnerId,
			packageId: String(record['packageId'] ?? ''),
			kodyId: String(record['kodyId'] ?? ''),
			sourceId: String(record['sourceId'] ?? ''),
			workflowName:
				typeof record['workflowName'] === 'string'
					? record['workflowName']
					: undefined,
			exportName: String(record['exportName'] ?? ''),
			idempotencyKey: String(record['idempotencyKey'] ?? ''),
			runAt: String(record['runAt'] ?? ''),
			params,
			safeToRepeat: record['safeToRepeat'] === true,
			planDate:
				typeof record['planDate'] === 'string' ? record['planDate'] : null,
			lineage,
			enqueuedCommit:
				typeof record['enqueuedCommit'] === 'string'
					? record['enqueuedCommit']
					: null,
			sourceRevision: parseWorkflowProjectionSourceRevision(
				record['sourceRevision'],
			),
			execution: parseAutomationExecution(record['execution']),
		})
	}
	throw new Error('Dynamic callable workflow payload sourceType is invalid.')
}

async function readWorkflowInstanceSummary(
	instance: WorkflowInstance,
): Promise<{ id: string; status?: string; error: string | null }> {
	const status = await instance.status()
	return {
		id: instance.id,
		status: typeof status?.status === 'string' ? status.status : undefined,
		error:
			typeof status?.error?.message === 'string' ? status.error.message : null,
	}
}

async function getExistingWorkflowInstance(
	workflow: Workflow<DynamicCallableWorkflowPayload>,
	id: string,
) {
	try {
		const instance = await workflow.get(id)
		return await readWorkflowInstanceSummary(instance)
	} catch (error) {
		if (isMissingWorkflowInstanceError(error)) {
			return null
		}
		throw error
	}
}

function isMissingWorkflowInstanceError(error: unknown) {
	if (!error || typeof error !== 'object') return false
	const workflowError = error as { code?: unknown; message?: unknown }
	if (workflowError.code === 404) return true
	const message =
		error instanceof Error
			? error.message
			: typeof workflowError.message === 'string'
				? workflowError.message
				: ''
	return /does not exist|not found|not_found|404/i.test(message)
}

function isDuplicateWorkflowInstanceError(error: unknown) {
	return (
		error instanceof Error &&
		/already exists|duplicate|conflict|409/i.test(error.message)
	)
}

function createWorkflowCreateResult(input: {
	summary: { id: string; status?: string }
	payload: DynamicCallableWorkflowPayload
}): PackageWorkflowCreateResult {
	return {
		ok: true,
		id: input.summary.id,
		workflow_name: input.payload.workflowName,
		source_type: input.payload.sourceType,
		package_id:
			input.payload.sourceType === 'package' ? input.payload.packageId : null,
		export_name:
			input.payload.sourceType === 'package' ? input.payload.exportName : null,
		run_at: input.payload.runAt,
		plan_date: input.payload.planDate,
		...(input.payload.sourceType === 'package'
			? {
					enqueued_commit: input.payload.enqueuedCommit ?? null,
					source_revision: payloadSourceRevision(input.payload),
				}
			: {}),
		status: input.summary.status,
	}
}

function payloadSourceRevision(
	payload: Extract<WorkflowPayloadFields, { sourceType: 'package' }>,
): WorkflowSourceRevisionPolicy {
	return payload.sourceRevision === 'pinned' ? 'pinned' : 'latest'
}

function createWorkflowCreateResultFromRow(
	row: WorkflowRunInspection,
): PackageWorkflowCreateResult {
	return {
		ok: true,
		id: row.id,
		workflow_name: row.workflowName,
		source_type: row.sourceType,
		package_id: row.sourceType === 'package' ? row.packageId : null,
		export_name: row.sourceType === 'package' ? row.exportName : null,
		run_at: row.runAt,
		plan_date: row.planDate,
		...(row.sourceType === 'package'
			? {
					enqueued_commit: row.enqueuedCommit,
					source_revision: row.sourceRevision,
				}
			: {}),
		...(row.status ? { status: row.status } : {}),
	}
}

function mapWorkflowProjectionToInspection(
	projection: WorkflowProjectionRecord,
	userId: OwnerId,
): WorkflowRunInspection {
	const rawStatus = projection.status
	const status =
		typeof rawStatus === 'string' && knownWorkflowStatuses.has(rawStatus)
			? (rawStatus as WorkflowRunStatus)
			: null
	return {
		id: projection.id,
		...(projection.isPackageBuild ? { isPackageBuild: true } : {}),
		userId,
		bindingName: normalizeWorkflowBindingName(projection.bindingName),
		sourceType: projection.sourceType,
		packageId: projection.packageId,
		kodyId: projection.kodyId,
		sourceId: projection.sourceId,
		workflowName: projection.workflowName,
		exportName: projection.exportName,
		idempotencyKey: projection.idempotencyKey,
		runAt: projection.runAt,
		planDate: projection.planDate,
		status,
		createdAt: projection.createdAt,
		updatedAt: projection.updatedAt,
		completedAt: projection.completedAt,
		lastError: projection.lastError,
		retryHint: projection.retryHint ?? null,
		enqueuedCommit: projection.enqueuedCommit ?? null,
		sourceRevision: projection.sourceRevision ?? null,
		progress: projection.progress ?? null,
	}
}

/**
 * RunLog-only idempotency lookup (binding-scoped; excludes `creating`).
 */
export async function findWorkflowRunByIdempotencyKey(input: {
	env: Pick<Env, 'RUN_LOG'>
	userId: OwnerId
	idempotencyKey: string
	bindingName?: WorkflowBindingName
}): Promise<WorkflowRunInspection | null> {
	const trimmedKey = input.idempotencyKey.trim()
	if (!trimmedKey) return null
	const bindingName = input.bindingName ?? dynamicCallableWorkflowsBindingName
	const projection = await findWorkflowProjectionByIdempotencyKey({
		env: input.env as Env,
		userId: input.userId,
		idempotencyKey: trimmedKey,
		bindingName,
	})
	return projection
		? mapWorkflowProjectionToInspection(projection, input.userId)
		: null
}

async function getWorkflowRunForUser(input: {
	env: Pick<Env, 'RUN_LOG'>
	userId: OwnerId
	id: string
}): Promise<WorkflowRunInspection | null> {
	const projection = await getWorkflowProjection({
		env: input.env as Env,
		userId: input.userId,
		id: input.id,
	})
	return projection
		? mapWorkflowProjectionToInspection(projection, input.userId)
		: null
}

/**
 * A packageCheck or packagePublishExternalPush run Kody dispatched, for
 * whoever follows it (packageRunResult). Null for any other workflow run.
 */
export async function getPackageRunForUser(input: {
	env: Pick<Env, 'APP_DB' | 'DYNAMIC_CALLABLE_WORKFLOWS' | 'RUN_LOG'>
	userId: OwnerId
	id: string
}): Promise<{
	status: WorkflowRunStatus
	progress: WorkflowProjectionProgress | null
	lastError: string | null
	retryHint: string | null
} | null> {
	const env = input.env as Env
	const projection = await getWorkflowProjection({
		env,
		userId: input.userId,
		id: input.id,
	})
	if (
		!projection ||
		projection.sourceType !== 'inline' ||
		!packageRunWorkflowNames.has(projection.workflowName ?? '')
	) {
		return null
	}
	if (projection.workflowName === reconciledPushPublishWorkflowName) {
		const { packageId, sourceId } = projection
		if (!packageId || !sourceId) return null
		const savedPackage = await getSavedPackageById(env.APP_DB, {
			userId: input.userId,
			packageId,
		})
		if (savedPackage?.sourceId !== sourceId) return null
	}
	const run = mapWorkflowProjectionToInspection(projection, input.userId)
	// The engine can stop a run without the run writing its own end.
	await refreshListedWorkflowRunStatuses({
		env,
		userId: input.userId,
		rows: [run],
		forceRefresh: false,
	})
	// A run still being created has a reservation and no engine status yet.
	const status =
		run.status ?? (projection.status === 'creating' ? 'queued' : null)
	return status
		? {
				status,
				progress: run.progress,
				lastError: run.lastError,
				retryHint: run.retryHint,
			}
		: null
}

// The workflow name and idempotency key are both caller-selectable. Tag
// builds using the same dispatch checks as the engine while we still have
// the original code and lineage. A status refresh has neither.
function packageBuildMarker(
	payload: WorkflowPayloadFields | DynamicCallableWorkflowPayload,
) {
	if (!('lineage' in payload)) return undefined
	return (
		(payload.sourceType === 'inline' &&
			isPublishWorkflow(payload) &&
			isDurablePublishWorkflowCode(payload.code)) ||
		isPackageCheckWorkflow(payload) ||
		isReconciledPushPublishWorkflow(payload)
	)
}

type WorkflowProjectionWrite = WorkflowRunStatusWrite & {
	id: string
	payload: WorkflowPayloadFields
	now?: string
	completedAt?: string | null
	createdAt?: string | null
}

/**
 * The one shape every workflow projection status write goes through. An
 * errored, terminated, or cancelled run always stores a non-empty reason.
 */
function buildWorkflowProjectionUpsert(
	input: WorkflowProjectionWrite,
): WorkflowProjectionUpsertInput {
	const lastError = input.failure ? input.failure.message.trim() : null
	if (input.failure && !lastError) {
		throw new Error(
			`Workflow run "${input.id}" cannot end ${input.status} without an error message.`,
		)
	}
	const now = input.now ?? new Date().toISOString()
	const provenance = workflowPayloadProvenance(input.payload)
	return {
		id: input.id,
		isPackageBuild: packageBuildMarker(input.payload),
		bindingName: dynamicCallableWorkflowsBindingName,
		sourceType: input.payload.sourceType,
		packageId: provenance?.packageId ?? null,
		kodyId: provenance?.kodyId ?? null,
		sourceId: provenance?.sourceId ?? null,
		workflowName: input.payload.workflowName,
		exportName:
			input.payload.sourceType === 'package' ? input.payload.exportName : null,
		idempotencyKey: input.payload.idempotencyKey,
		runAt: input.payload.runAt,
		planDate: input.payload.planDate,
		status: input.status,
		createdAt: input.createdAt ?? now,
		updatedAt: now,
		completedAt: input.completedAt ?? null,
		lastError,
		retryHint: input.failure?.retryHint ?? null,
		enqueuedCommit: input.payload.enqueuedCommit ?? null,
		...(input.payload.sourceType === 'package'
			? { sourceRevision: payloadSourceRevision(input.payload) }
			: {}),
	}
}

/**
 * Package a run belongs to: the package export itself, or the package context
 * an inline run was launched under (for example a durable publish), so
 * `package_id` filters find both without parsing the idempotency key.
 */
function workflowPayloadProvenance(payload: WorkflowPayloadFields) {
	if (payload.sourceType === 'package') {
		return {
			packageId: payload.packageId,
			kodyId: payload.kodyId,
			sourceId: payload.sourceId,
		}
	}
	if (!payload.packageContext) return null
	return {
		packageId: payload.packageContext.packageId,
		kodyId: payload.packageContext.kodyId,
		sourceId: payload.packageContext.sourceId ?? null,
	}
}

function payloadFromWorkflowInspection(
	row: WorkflowRunInspection,
): WorkflowPayloadFields {
	if (row.sourceType === 'package') {
		return {
			version: 2,
			sourceType: 'package',
			userId: row.userId,
			packageId: row.packageId ?? '',
			kodyId: row.kodyId ?? '',
			sourceId: row.sourceId ?? '',
			workflowName: row.workflowName,
			exportName: row.exportName ?? '.',
			idempotencyKey: row.idempotencyKey,
			runAt: row.runAt,
			planDate: row.planDate,
			...(row.enqueuedCommit ? { enqueuedCommit: row.enqueuedCommit } : {}),
			...(row.sourceRevision === 'pinned' && row.enqueuedCommit
				? { sourceRevision: 'pinned' as const }
				: {}),
		}
	}
	return {
		version: 3,
		sourceType: 'inline',
		userId: row.userId,
		packageContext:
			row.packageId && row.kodyId
				? {
						packageId: row.packageId,
						kodyId: row.kodyId,
						sourceId: row.sourceId,
					}
				: null,
		...(row.enqueuedCommit ? { enqueuedCommit: row.enqueuedCommit } : {}),
		workflowName: row.workflowName,
		code: '',
		idempotencyKey: row.idempotencyKey,
		runAt: row.runAt,
		planDate: row.planDate,
	}
}

async function createInlineWorkflowInstanceId(input: {
	userId: OwnerId
	workflowName: string
	idempotencyKey: string
	runAt: string | Date
	options?: {
		includeRunAt?: boolean
	}
}) {
	const canonical = canonicalJsonStringify({
		userId: normalizeOwnerId(input.userId, 'userId'),
		sourceType: 'inline',
		workflowName: normalizeNonEmptyString(input.workflowName, 'workflowName'),
		idempotencyKey: normalizeNonEmptyString(
			input.idempotencyKey,
			'idempotencyKey',
		),
		...(input.options?.includeRunAt === false
			? {}
			: { runAt: normalizeRunAt(input.runAt) }),
	})
	return `dynwf-${(await sha256Base64Url(canonical)).slice(0, 43)}`
}

async function createDynamicCallableWorkflowInstanceId(
	payload: WorkflowPayloadFields,
	options?: {
		includeRunAt?: boolean
	},
) {
	if (payload.sourceType === 'package') {
		return await createPackageWorkflowInstanceId({ ...payload, options })
	}
	return await createInlineWorkflowInstanceId({ ...payload, options })
}

function isTerminalWorkflowStatus(status: string | null | undefined): boolean {
	return status != null && terminalWorkflowStatuses.has(status)
}

async function projectWorkflowRun(
	input: WorkflowProjectionWrite & {
		env: Pick<Env, 'RUN_LOG'>
		userId: OwnerId
	},
) {
	const env = input.env as Env
	const existing = await getWorkflowProjection({
		env,
		userId: input.userId,
		id: input.id,
	})
	// Terminal stickiness: a later queued/running/creating write must not
	// regress cancelled/complete/errored/terminated projections.
	if (
		isTerminalWorkflowStatus(existing?.status) &&
		input.status != null &&
		!isTerminalWorkflowStatus(input.status)
	) {
		return
	}
	const { env: _env, userId: _userId, ...write } = input
	const projection = buildWorkflowProjectionUpsert({
		...write,
		createdAt: input.createdAt ?? existing?.createdAt ?? null,
	})
	await upsertWorkflowProjection({
		env,
		userId: input.userId,
		projection,
	})
}

async function updateWorkflowRunStatus(
	input: WorkflowProjectionWrite & { env: Pick<Env, 'RUN_LOG'> },
) {
	await projectWorkflowRun({ ...input, userId: input.payload.userId })
}

function assertWorkflowCreateBodyShape(body: PackageWorkflowCreateInput): {
	code: string | null
	exportName: string | null
} {
	const record = body as PackageWorkflowCreateInput & Record<string, unknown>
	const code =
		typeof record.code === 'string' && record.code.trim() ? record.code : null
	const exportName =
		typeof record.exportName === 'string' && record.exportName.trim()
			? record.exportName
			: null
	if ((code ? 1 : 0) + (exportName ? 1 : 0) !== 1) {
		throw new Error(
			'workflows.create requires exactly one of exportName or code.',
		)
	}
	if (
		record.safeToRepeat !== undefined &&
		typeof record.safeToRepeat !== 'boolean'
	) {
		throw new Error('workflows.create safeToRepeat must be a boolean.')
	}
	const sourceRevision = record.sourceRevision
	if (sourceRevision !== undefined) {
		if (sourceRevision !== 'latest' && sourceRevision !== 'pinned') {
			throw new Error(
				'workflows.create sourceRevision must be "latest" or "pinned".',
			)
		}
		if (code) {
			throw new Error(
				'workflows.create sourceRevision applies to package exports only; inline code is already stored with the workflow.',
			)
		}
	}
	return { code, exportName }
}

type InspectWorkflowParams = (
	params: PackageWorkflowParams,
) => Promise<
	Awaited<ReturnType<OrgHostClient['inspectWorkflowParams']>> | undefined
>

async function resolveWorkflowPayload(input: {
	env: Pick<Env, 'APP_DB'>
	userId: OwnerId
	packageContext?: {
		packageId: string
		kodyId: string
		sourceId?: string | null
	} | null
	body: PackageWorkflowCreateInput
	lineage: RequestLineage
	enqueuedCommit?: string | null
}): Promise<DynamicCallableWorkflowPayload> {
	const body = input.body as PackageWorkflowCreateInput &
		Record<string, unknown>
	const { code, exportName } = assertWorkflowCreateBodyShape(input.body)
	const execution = resolveWorkflowExecution({
		raw: body.execution,
		code,
		lineage: input.lineage,
	})
	if (code) {
		return createInlineWorkflowPayload({
			userId: input.userId,
			packageContext: input.packageContext,
			enqueuedCommit: input.enqueuedCommit,
			workflowName: input.body.workflowName,
			code,
			idempotencyKey: input.body.idempotencyKey,
			runAt: input.body.runAt,
			params: input.body.params,
			lineage: input.lineage,
			safeToRepeat: input.body.safeToRepeat === true,
		})
	}
	const packageIdOrKodyId =
		(typeof body.packageId === 'string' ? body.packageId.trim() : '') ||
		input.packageContext?.packageId?.trim()
	if (!packageIdOrKodyId) {
		throw new Error(
			'workflows.create requires packageId when exportName is used outside package runtime context.',
		)
	}
	const savedPackage = await resolveSavedPackageRef(input.env.APP_DB, {
		userId: input.userId,
		ref: packageIdOrKodyId,
	})
	if (!savedPackage) {
		throw new McpCallerError(
			`Package "${packageIdOrKodyId}" was not found or is not owned by the current user.`,
		)
	}
	const sourceRevision = input.body.sourceRevision ?? 'latest'
	// Enqueue provenance: the revision an attempt would run if it started now.
	const sourceRow = await getEntitySourceByIdForUser(input.env.APP_DB, {
		id: savedPackage.sourceId,
		userId: input.userId,
	})
	const enqueuedCommit = sourceRow?.published_commit?.trim() || null
	if (sourceRevision === 'pinned' && !enqueuedCommit) {
		throw new Error(
			`workflows.create cannot pin package "${savedPackage.kodyId}": it has no published revision yet. Publish it first, or omit sourceRevision.`,
		)
	}
	return createDynamicPackageWorkflowPayload({
		userId: input.userId,
		packageId: savedPackage.id,
		kodyId: savedPackage.kodyId,
		sourceId: savedPackage.sourceId,
		workflowName: input.body.workflowName,
		exportName: exportName ?? '',
		idempotencyKey: input.body.idempotencyKey,
		runAt: input.body.runAt,
		params: input.body.params,
		lineage: input.lineage,
		enqueuedCommit,
		sourceRevision,
		execution,
		safeToRepeat: input.body.safeToRepeat === true,
	})
}

/**
 * `workflows.create({ execution })`: same rules as an automation's setting.
 * Checked at enqueue so a malformed setting fails up front.
 */
function resolveWorkflowExecution(input: {
	raw: unknown
	code: string | null | undefined
	lineage: RequestLineage
}): AutomationExecution | null {
	if (input.raw === undefined || input.raw === null) return null
	if (input.code) {
		throw new Error(
			'workflows.create execution needs exportName: an execution context runs a package export, not inline code.',
		)
	}
	const parsed = getAutomationExecutionSchema().safeParse(input.raw)
	if (!parsed.success) {
		throw new Error(
			`workflows.create execution is invalid: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
		)
	}
	if (parsed.data.whenOffline === 'queue') {
		throw new Error(
			'workflows.create execution cannot use whenOffline: "queue": a workflow step needs its result before the next step runs. Omit whenOffline so an offline context fails the step.',
		)
	}
	if (!input.lineage.actor?.userId) {
		throw new Error(
			'workflows.create execution needs a signed-in person. Omit execution to run on Kody cloud.',
		)
	}
	return parsed.data
}

export async function createDynamicCallableWorkflow(input: {
	inspectWorkflowParams?: InspectWorkflowParams
	env: Pick<Env, 'APP_DB' | 'DYNAMIC_CALLABLE_WORKFLOWS' | 'RUN_LOG'>
	userId: OwnerId
	userEmail?: string | null
	packageContext?: {
		packageId: string
		kodyId: string
		sourceId?: string | null
	} | null
	body: PackageWorkflowCreateInput
	/** The run that starts the workflow; every step inherits it. */
	lineage: RequestLineage
	/**
	 * Inline runs with a packageContext: the package commit the launching
	 * operation targets, recorded as enqueued_commit. Package exports resolve
	 * their own published commit.
	 */
	enqueuedCommit?: string | null
	/**
	 * Id of the latest run for `body.idempotencyKey` that this create replaces
	 * (a dead terminal run, or a complete one the caller must not replay). The
	 * new run's id derives from it, so concurrent replacements of one run
	 * converge on a single successor.
	 */
	rerunOf?: string | null
}): Promise<PackageWorkflowCreateResult> {
	const env = input.env as Env
	const workflowBinding = resolveWorkflowEngineBinding(
		input.env,
		dynamicCallableWorkflowsBindingName,
	)
	assertWorkflowCreateBodyShape(input.body)
	const idempotencyKeyInput =
		typeof input.body.idempotencyKey === 'string'
			? input.body.idempotencyKey.trim()
			: ''
	const rerunOf = input.rerunOf?.trim() || null
	const reconcile =
		input.body.workflowName === reconciledPushPublishWorkflowName &&
		input.body.code === reconciledPushPublishWorkflowCode &&
		isReconcileLineage(input.lineage)
	const isPublished = async (row: WorkflowRunInspection) =>
		row.status === 'complete' &&
		input.packageContext?.sourceId &&
		input.enqueuedCommit &&
		(
			await getEntitySourceByIdForUser(env.APP_DB, {
				id: input.packageContext.sourceId,
				userId: input.userId,
			})
		)?.published_commit === input.enqueuedCommit
	const refreshPublish = (row: WorkflowRunInspection) =>
		refreshListedWorkflowRunStatuses({
			env,
			userId: input.userId,
			rows: [row],
			forceRefresh: true,
		})
	const existingResult = async (row: WorkflowRunInspection) => {
		if (reconcile) await refreshPublish(row)
		const result = createWorkflowCreateResultFromRow(row)
		if (!reconcile) return result
		if (!isTerminalWorkflowStatus(row.status)) {
			return { ...result, skippedActivePublish: true as const }
		}
		return (await isPublished(row))
			? { ...result, skippedPublishedCommit: true as const }
			: result
	}
	if (rerunOf && !idempotencyKeyInput) {
		throw new Error('rerunOf requires an idempotency key.')
	}
	if (idempotencyKeyInput) {
		const existingRun = await findWorkflowRunByIdempotencyKey({
			env,
			userId: input.userId,
			idempotencyKey: idempotencyKeyInput,
			bindingName: dynamicCallableWorkflowsBindingName,
		})
		if (existingRun && existingRun.id !== rerunOf) {
			return existingResult(existingRun)
		}
	}
	// Parameters do not participate in the engine id. Defer inspection until
	// we know this is a new run, even if the projection was lost after create.
	const { params } = input.body
	const inspect = input.inspectWorkflowParams
	const deferParams =
		inspect && params && typeof params === 'object' && !Array.isArray(params)
	const payload = await resolveWorkflowPayload(
		deferParams
			? { ...input, body: { ...input.body, params: undefined } }
			: input,
	)
	// An explicit idempotency key must single-flight even before the RunLog
	// projection row is written, so its engine id is deterministic: the base
	// id for a first run, or one derived from the run it replaces.
	const id = await createDynamicCallableWorkflowInstanceId(
		rerunOf
			? {
					...payload,
					idempotencyKey: `${idempotencyKeyInput}:rerun-of:${rerunOf}`,
				}
			: payload,
		{ includeRunAt: !idempotencyKeyInput },
	)
	const existing = await getExistingWorkflowInstance(workflowBinding, id)
	if (deferParams) {
		// Recovery retains the original local validation. Never depend on a
		// Loader call to repair a projection for work already accepted.
		const result = existing ? undefined : await inspect(params)
		if (result) checkWorkflowParamsSize(result.bytes)
		payload.params =
			result && !result.needsNormalization
				? params
				: normalizePackageWorkflowParams(params)
	}
	if (existing) {
		await projectWorkflowRun({
			env,
			userId: input.userId,
			id,
			payload,
			...workflowStatusWriteFromEngine({
				status: existing.status,
				engineError: existing.error,
				workflowName: payload.workflowName,
			}),
		})
		if (idempotencyKeyInput) {
			const projectedRun = await findWorkflowRunByIdempotencyKey({
				env,
				userId: input.userId,
				idempotencyKey: idempotencyKeyInput,
				bindingName: dynamicCallableWorkflowsBindingName,
			})
			if (projectedRun) return existingResult(projectedRun)
		}
		return createWorkflowCreateResult({ summary: existing, payload })
	}

	const reservationProjection = buildWorkflowProjectionUpsert({
		id,
		payload,
		status: creatingWorkflowProjectionStatus,
	})
	const reserve = () =>
		reserveWorkflowProjectionSlot({
			env,
			userId: input.userId,
			projection: reservationProjection,
			...(reconcile ? { skipActivePackagePublish: true } : {}),
		})
	const releaseCreatingReservation = async () => {
		await deleteWorkflowProjectionIfCreating({
			env,
			userId: input.userId,
			id,
		})
	}

	const reserveAndCheckEntitlement = async () => {
		let retriedAfterRefresh = false
		for (;;) {
			let currentReservation = await reserve()
			while (!currentReservation.reserved) {
				// Insert-only reserve refused to clobber queued/running/terminal.
				const row = mapWorkflowProjectionToInspection(
					currentReservation.projection,
					input.userId,
				)
				if (!currentReservation.skippedActivePublish) {
					return {
						kind: 'existing' as const,
						result: await existingResult(row),
					}
				}
				await refreshPublish(row)
				if (!isTerminalWorkflowStatus(row.status)) {
					return {
						kind: 'existing' as const,
						result: {
							...createWorkflowCreateResultFromRow(row),
							skippedActivePublish: true as const,
						},
					}
				}
				if (await isPublished(row)) {
					return {
						kind: 'existing' as const,
						result: {
							...createWorkflowCreateResultFromRow(row),
							skippedPublishedCommit: true as const,
						},
					}
				}
				currentReservation = await reserve()
			}

			// APP_DB remains for entitlement plan lookup only (not workflow projection).
			try {
				await assertWithinEntitlement({
					db: input.env.APP_DB,
					userId: payload.userId,
					email: input.userEmail,
					resource: 'concurrent_workflows',
					getCurrent: async () => currentReservation.countBeforeReservation,
				})
				return { kind: 'reserved' as const, reservation: currentReservation }
			} catch (error) {
				await releaseCreatingReservation()
				if (
					!retriedAfterRefresh &&
					isEntitlementLimitError(error) &&
					error.details.resource === 'concurrent_workflows'
				) {
					retriedAfterRefresh = true
					const freed = await refreshStaleActiveWorkflowSlots({
						env,
						userId: input.userId,
						bindingName: dynamicCallableWorkflowsBindingName,
					}).catch((refreshError) => {
						console.warn(
							'Failed to refresh stale active workflow slots after concurrent_workflows limit:',
							refreshError,
						)
						return false
					})
					if (freed) continue
				}
				throw error
			}
		}
	}

	const reservedOutcome = await reserveAndCheckEntitlement()
	if (reservedOutcome.kind === 'existing') {
		return reservedOutcome.result
	}
	const reservation = reservedOutcome.reservation

	let instance: WorkflowInstance
	try {
		instance = await workflowBinding.create({
			id,
			params: payload,
			retention: {
				successRetention: '30 days',
				errorRetention: '30 days',
			},
		})
	} catch (error) {
		if (isDuplicateWorkflowInstanceError(error)) {
			const concurrent = await getExistingWorkflowInstance(workflowBinding, id)
			if (concurrent) {
				await projectWorkflowRun({
					env,
					userId: input.userId,
					id,
					payload,
					...workflowStatusWriteFromEngine({
						status: concurrent.status,
						engineError: concurrent.error,
						workflowName: payload.workflowName,
					}),
				})
				if (idempotencyKeyInput) {
					const projectedRun = await findWorkflowRunByIdempotencyKey({
						env,
						userId: input.userId,
						idempotencyKey: idempotencyKeyInput,
						bindingName: dynamicCallableWorkflowsBindingName,
					})
					if (projectedRun) {
						return createWorkflowCreateResultFromRow(projectedRun)
					}
				}
				return createWorkflowCreateResult({
					summary: concurrent,
					payload,
				})
			}
		}
		await releaseCreatingReservation()
		throw error
	}
	await projectWorkflowRun({
		env,
		userId: input.userId,
		id,
		payload,
		status: 'queued',
		createdAt: reservation.projection.createdAt,
	})
	const summary = await readWorkflowInstanceSummary(instance)
	if (summary.status) {
		await projectWorkflowRun({
			env,
			userId: input.userId,
			id,
			payload,
			...workflowStatusWriteFromEngine({
				status: summary.status,
				engineError: summary.error,
				workflowName: payload.workflowName,
			}),
			createdAt: reservation.projection.createdAt,
		})
	}
	if (idempotencyKeyInput) {
		const projectedRun = await findWorkflowRunByIdempotencyKey({
			env,
			userId: input.userId,
			idempotencyKey: idempotencyKeyInput,
			bindingName: dynamicCallableWorkflowsBindingName,
		})
		if (projectedRun) return createWorkflowCreateResultFromRow(projectedRun)
	}
	return createWorkflowCreateResult({ summary, payload })
}

export type CancelWorkflowRunResult =
	| { outcome: 'not_found' }
	| { outcome: 'already_terminal'; run: WorkflowRunInspection }
	| { outcome: 'cancelled'; run: WorkflowRunInspection }

export async function cancelWorkflowRunForUser(input: {
	env: Pick<Env, 'DYNAMIC_CALLABLE_WORKFLOWS' | 'RUN_LOG'>
	userId: OwnerId
	workflowRunId: string
}): Promise<CancelWorkflowRunResult> {
	const env = input.env as Env
	const workflowRunId = normalizeNonEmptyString(
		input.workflowRunId,
		'workflowRunId',
	)
	// USER-ISOLATION BOUNDARY: never touch the workflow binding before this
	// ownership check passes. RunLog is keyed by userId.
	const owned = await getWorkflowRunForUser({
		env,
		userId: input.userId,
		id: workflowRunId,
	})
	if (!owned) {
		return { outcome: 'not_found' }
	}
	const row = owned
	const terminalResult = async (
		run: WorkflowRunInspection,
		outcome: 'already_terminal' | 'cancelled' = 'already_terminal',
	): Promise<CancelWorkflowRunResult> => {
		// A refresh or another cancel can record the engine's termination
		// before our write, or a caller can die after projecting cancellation.
		// Neither instance can finish its steps. Only running rows are closed.
		if (run.status === 'terminated' || run.status === 'cancelled') {
			await closeStoppedWorkflowAttemptRuns({
				env,
				userId: input.userId,
				workflowId: run.id,
				outcome: 'cancelled',
			})
		}
		return { outcome, run }
	}
	if (row.status !== null && terminalWorkflowStatuses.has(row.status)) {
		return await terminalResult(row)
	}
	const workflowBinding = resolveWorkflowEngineBinding(env, row.bindingName)
	let instance: WorkflowInstance | null = null
	try {
		instance = await workflowBinding.get(row.id)
	} catch (error) {
		if (!isMissingWorkflowInstanceError(error)) {
			throw error
		}
	}
	if (instance) {
		try {
			// Terminate before projecting cancelled: if the run finishes first,
			// terminate throws instead of stamping cancelled over a finished run.
			await instance.terminate()
		} catch (error) {
			// Per Cloudflare WorkflowInstance.terminate (worker-configuration.d.ts):
			// "Terminate the instance. If it is errored, terminated or complete, an
			// error will be thrown." — that contract makes catch-and-reread correct.
			let statusResult: InstanceStatus | null = null
			try {
				statusResult = await instance.status()
			} catch {
				throw error
			}
			const engineStatus =
				typeof statusResult?.status === 'string' ? statusResult.status : null
			if (engineStatus && terminalWorkflowStatuses.has(engineStatus)) {
				const now = new Date().toISOString()
				const payload = payloadFromWorkflowInspection(row)
				await projectWorkflowRun({
					env,
					userId: input.userId,
					id: row.id,
					payload,
					...workflowStatusWriteFromEngine({
						status: engineStatus,
						engineError: statusResult?.error?.message ?? null,
						workflowName: payload.workflowName,
					}),
					now,
					completedAt: row.completedAt ?? now,
					createdAt: row.createdAt,
				})
				const latest = await getWorkflowRunForUser({
					env,
					userId: input.userId,
					id: row.id,
				})
				if (latest && isTerminalWorkflowStatus(latest.status)) {
					return await terminalResult(latest)
				}
				return await terminalResult({
					...row,
					status: engineStatus as WorkflowRunStatus,
					updatedAt: now,
					completedAt: row.completedAt ?? now,
				})
			}
			throw error
		}
	} else {
		// Missing engine instance: re-read before deciding. A concurrent create
		// may still own a `creating` reservation; reporting cancelled here would
		// let that create overtake with queued/running.
		const latestMissing = await getWorkflowProjection({
			env,
			userId: input.userId,
			id: row.id,
		})
		if (!latestMissing) {
			throw new Error(
				`Workflow run "${row.id}" disappeared while cancelling for the current user.`,
			)
		}
		// `creating` is not a Cloudflare WorkflowRunStatus, so inspection mapping
		// nulls it — check the raw projection before mapping.
		if (latestMissing.status === creatingWorkflowProjectionStatus) {
			// Same shape as package-invocation `invocation_in_progress` (retryable).
			throw new Error(
				`Workflow run "${row.id}" is still being created; retry cancellation shortly.`,
			)
		}
		const latestMissingRun = mapWorkflowProjectionToInspection(
			latestMissing,
			input.userId,
		)
		if (
			latestMissingRun.status !== null &&
			terminalWorkflowStatuses.has(latestMissingRun.status)
		) {
			return await terminalResult(latestMissingRun)
		}
		// Non-creating active/unknown with no engine instance (retention expiry):
		// nothing can fire, so projecting cancelled below is safe.
	}
	const now = new Date().toISOString()
	// The workflow can finish its own terminal write while the engine still
	// reports running and accepts terminate. Check for that outcome here.
	// RunLog also guards the upsert if completion lands after this read.
	const beforeCancel = await getWorkflowProjection({
		env,
		userId: input.userId,
		id: row.id,
	})
	if (!beforeCancel) {
		throw new Error(
			`Workflow run "${row.id}" disappeared while cancelling for the current user.`,
		)
	}
	const beforeCancelRun = mapWorkflowProjectionToInspection(
		beforeCancel,
		input.userId,
	)
	if (
		beforeCancelRun.status !== null &&
		terminalWorkflowStatuses.has(beforeCancelRun.status)
	) {
		return await terminalResult(beforeCancelRun)
	}
	const payload = payloadFromWorkflowInspection(beforeCancelRun)
	await projectWorkflowRun({
		env,
		userId: input.userId,
		id: row.id,
		payload,
		status: 'cancelled',
		failure: workflowRunFailureFromEngine({
			status: 'cancelled',
			engineError: 'The run was cancelled by request before it finished.',
			workflowName: payload.workflowName,
		}),
		now,
		completedAt: beforeCancelRun.completedAt ?? now,
		createdAt: beforeCancelRun.createdAt,
	})
	const projected = await getWorkflowProjection({
		env,
		userId: input.userId,
		id: row.id,
	})
	if (!projected) {
		throw new Error(
			`Workflow run "${row.id}" disappeared while cancelling for the current user.`,
		)
	}
	const projectedRun = mapWorkflowProjectionToInspection(
		projected,
		input.userId,
	)
	if (projectedRun.status === 'cancelled') {
		return await terminalResult(projectedRun, 'cancelled')
	}
	if (
		projectedRun.status !== null &&
		terminalWorkflowStatuses.has(projectedRun.status)
	) {
		return await terminalResult(projectedRun)
	}
	// A newer active write may have made this cancellation's timestamp stale.
	// Termination succeeded or the instance was missing. Report cancellation
	// while the next listWorkflowRunsForUser refresh reconciles engine state.
	return {
		outcome: 'cancelled',
		run: { ...projectedRun, status: 'cancelled' },
	}
}

/**
 * Terminate every non-terminal workflow run the user owns (account deletion).
 * Each run goes through {@link cancelWorkflowRunForUser}, so a run that is
 * still `creating` throws and the caller retries instead of leaving an engine
 * instance running after the account's storage is purged.
 */
export async function cancelActiveWorkflowRunsForUser(input: {
	env: Pick<Env, 'DYNAMIC_CALLABLE_WORKFLOWS' | 'RUN_LOG'>
	userId: OwnerId
}): Promise<number> {
	const env = input.env as Env
	let cancelled = 0
	for (const status of workflowProjectionReservationStatuses) {
		let cursor: string | null = null
		do {
			const page = await listWorkflowProjections({
				env,
				userId: input.userId,
				status,
				cursor,
				limit: runRecordMaxPageSize,
			})
			for (const projection of page.projections) {
				const result = await cancelWorkflowRunForUser({
					env,
					userId: input.userId,
					workflowRunId: projection.id,
				})
				if (result.outcome === 'cancelled') cancelled += 1
			}
			cursor = page.nextCursor
		} while (cursor)
	}
	return cancelled
}

export type ListWorkflowRunsForUserFilter = {
	/** Exact workflow run id (dynwf-… or pkgwf-…). */
	workflowId?: string | null
	status?: string | null
	packageId?: string | null
	/** Inclusive ISO lower bound on created_at. */
	since?: string | null
}

export async function listWorkflowRunsForUser(input: {
	env: Pick<Env, 'DYNAMIC_CALLABLE_WORKFLOWS' | 'RUN_LOG'>
	userId: OwnerId
	limit?: number
	refreshStatus?: boolean
	filter?: ListWorkflowRunsForUserFilter | null
}): Promise<Array<WorkflowRunInspection>> {
	return (await listWorkflowRunPageForUser(input)).workflows
}

export class InvalidWorkflowRunCursorError extends Error {
	constructor() {
		super('cursor is not a valid workflowRunList next_cursor value.')
		this.name = 'InvalidWorkflowRunCursorError'
	}
}

/** One newest-first page of workflow runs; pass `nextCursor` back for the next page. */
export async function listWorkflowRunPageForUser(input: {
	env: Pick<Env, 'DYNAMIC_CALLABLE_WORKFLOWS' | 'RUN_LOG'>
	userId: OwnerId
	limit?: number
	cursor?: string | null
	refreshStatus?: boolean
	filter?: ListWorkflowRunsForUserFilter | null
}): Promise<{
	workflows: Array<WorkflowRunInspection>
	nextCursor: string | null
}> {
	const env = input.env as Env
	const limit = Math.min(Math.max(input.limit ?? 25, 1), 100)
	const cursor = input.cursor?.trim() || null
	const cursorPosition = cursor ? decodeWorkflowProjectionCursor(cursor) : null
	if (cursor && !cursorPosition) throw new InvalidWorkflowRunCursorError()
	const filter = input.filter ?? null
	const statusFilter = filter?.status?.trim() || null
	const shared = {
		env,
		userId: input.userId,
		bindingName: dynamicCallableWorkflowsBindingName,
		id: filter?.workflowId ?? null,
		packageId: filter?.packageId ?? null,
		since: filter?.since ?? null,
	} as const

	if (!statusFilter) {
		const listed = await listWorkflowProjections({
			...shared,
			limit,
			cursor,
		})
		const rows = listed.projections.map((projection) =>
			mapWorkflowProjectionToInspection(projection, input.userId),
		)
		if (input.refreshStatus !== false) {
			await recordServerTiming('workflow-status', () =>
				refreshListedWorkflowRunStatuses({
					env,
					userId: input.userId,
					rows,
					forceRefresh: false,
				}),
			)
		}
		return { workflows: rows, nextCursor: listed.nextCursor }
	}

	// Exact SQL matches plus every active projection (page through; max plan
	// allows more concurrent workflows than one list page). Refresh actives,
	// then keep only the requested status so stale "running" rows that already
	// finished are not missed and older terminal rows are not dropped behind a
	// newest-page window of actives.
	const [exact, activeProjections] = await Promise.all([
		listWorkflowProjections({
			...shared,
			status: statusFilter,
			limit,
			cursor,
		}),
		listAllActiveWorkflowProjections(shared),
	])
	const byId = new Map<string, WorkflowRunInspection>()
	for (const projection of [...exact.projections, ...activeProjections]) {
		if (byId.has(projection.id)) continue
		if (
			cursorPosition &&
			!isAfterWorkflowProjectionCursor(projection, cursorPosition)
		) {
			continue
		}
		byId.set(
			projection.id,
			mapWorkflowProjectionToInspection(projection, input.userId),
		)
	}
	const rows = [...byId.values()]
	await refreshListedWorkflowRunStatuses({
		env,
		userId: input.userId,
		rows,
		forceRefresh: true,
	})
	const matching = rows
		.filter((row) => row.status === statusFilter)
		.sort((left, right) => {
			const byCreated = right.createdAt.localeCompare(left.createdAt)
			if (byCreated !== 0) return byCreated
			return right.id.localeCompare(left.id)
		})
	const workflows = matching.slice(0, limit)
	const last = workflows[workflows.length - 1]
	const hasMore = matching.length > limit || exact.nextCursor !== null
	return {
		workflows,
		nextCursor: hasMore && last ? encodeWorkflowProjectionCursor(last) : null,
	}
}

async function listAllActiveWorkflowProjections(shared: {
	env: Env
	userId: OwnerId
	bindingName: string
	id?: string | null
	packageId?: string | null
	since?: string | null
}) {
	const projections: Array<
		Awaited<ReturnType<typeof listWorkflowProjections>>['projections'][number]
	> = []
	let cursor: string | null = null
	do {
		const page = await listWorkflowProjections({
			...shared,
			statuses: activeWorkflowStatusValues,
			limit: runRecordMaxPageSize,
			cursor,
		})
		projections.push(...page.projections)
		cursor = page.nextCursor
	} while (cursor)
	return projections
}

export function workflowStatusNeedsRefresh(
	row: Pick<WorkflowRunInspection, 'status' | 'updatedAt'>,
	nowMs = Date.now(),
) {
	if (!row.status || !activeWorkflowStatuses.has(row.status)) return false
	const updatedAtMs = new Date(row.updatedAt).getTime()
	return (
		!Number.isFinite(updatedAtMs) ||
		nowMs - updatedAtMs >= workflowStatusRefreshTtlMs
	)
}

const missingWorkflowInstanceReconcileGraceMs = 5 * 60_000
const opportunisticWorkflowRefreshTimeoutMs = 5_000
const workflowRefreshLogIntervalMs = 60_000
let lastWorkflowRefreshFallbackLogAt = -Infinity

async function refreshStaleActiveWorkflowSlots(input: {
	env: Env
	userId: OwnerId
	bindingName: string
}) {
	const activeProjections = await listAllActiveWorkflowProjections({
		env: input.env,
		userId: input.userId,
		bindingName: input.bindingName,
	})
	if (activeProjections.length === 0) return false
	const rows = activeProjections.map((projection) =>
		mapWorkflowProjectionToInspection(projection, input.userId),
	)
	const results = await Promise.allSettled(
		rows.map((row) =>
			refreshListedWorkflowRunStatuses({
				env: input.env,
				userId: input.userId,
				rows: [row],
				forceRefresh: true,
				reconcileMissingAfterMs: missingWorkflowInstanceReconcileGraceMs,
			}),
		),
	)
	for (const result of results) {
		if (result.status === 'rejected') {
			console.warn(
				'Failed to refresh stale active workflow slot after concurrent_workflows limit:',
				result.reason,
			)
		}
	}
	return rows.some((row) => isTerminalWorkflowStatus(row.status))
}

async function refreshListedWorkflowRunStatuses(input: {
	env: Env
	userId: OwnerId
	rows: Array<WorkflowRunInspection>
	forceRefresh: boolean
	reconcileMissingAfterMs?: number
}) {
	const now = new Date()
	await Promise.all(
		input.rows.map(async (row) => {
			if (!row.status || !activeWorkflowStatuses.has(row.status)) return
			if (
				!input.forceRefresh &&
				!workflowStatusNeedsRefresh(row, now.getTime())
			)
				return
			const workflowBinding = resolveWorkflowEngineBinding(
				input.env,
				row.bindingName,
			)
			const readSummary = async (signal?: AbortSignal) => {
				let instance: WorkflowInstance
				try {
					instance = await workflowBinding.get(row.id)
				} catch (error) {
					if (isMissingWorkflowInstanceError(error)) return null
					throw error
				}
				signal?.throwIfAborted()
				return readWorkflowInstanceSummary(instance)
			}
			let summary: Awaited<ReturnType<typeof readSummary>>
			try {
				summary = input.forceRefresh
					? await readSummary()
					: await withDeadline(
							{
								label: 'workflows.refresh_status',
								timeoutMs: opportunisticWorkflowRefreshTimeoutMs,
							},
							readSummary,
						)
			} catch (error) {
				if (input.forceRefresh) throw error
				const timedOut = isDeadlineExceededError(error)
				const message = getErrorMessage(error)
				if (
					!timedOut &&
					message !== 'internal error' &&
					!isCloudflareOpaqueInternalErrorMessage(message)
				) {
					throw error
				}
				const logAt = Date.now()
				if (
					logAt - lastWorkflowRefreshFallbackLogAt >=
					workflowRefreshLogIntervalMs
				) {
					lastWorkflowRefreshFallbackLogAt = logAt
					console.info('workflow-status-refresh-fallback', {
						reason: timedOut ? 'deadline' : 'engine_internal_error',
					})
				}
				return
			}
			if (!summary) {
				const lastActivityMs = Date.parse(row.updatedAt || row.createdAt)
				if (
					input.reconcileMissingAfterMs !== undefined &&
					Number.isFinite(lastActivityMs) &&
					now.getTime() - lastActivityMs >= input.reconcileMissingAfterMs
				) {
					const completedAt = now.toISOString()
					const lastError =
						'Workflow instance is no longer present in the workflow engine.'
					row.status = 'terminated'
					row.updatedAt = completedAt
					row.completedAt = completedAt
					row.lastError = lastError
					const payload = payloadFromWorkflowInspection(row)
					await projectWorkflowRun({
						env: input.env,
						userId: input.userId,
						id: row.id,
						payload,
						status: 'terminated',
						failure: {
							message: lastError,
							retryHint: null,
						},
						now: completedAt,
						completedAt,
						createdAt: row.createdAt,
					})
				}
				return
			}
			if (!summary.status || !knownWorkflowStatuses.has(summary.status)) return
			if (summary.status === row.status) return
			// The engine ended a run that never wrote its own end (it threw
			// before its error handling, or its Worker died): keep the engine's
			// reason.
			const write = workflowStatusWriteFromEngine({
				status: summary.status,
				engineError: summary.error,
				workflowName: row.workflowName,
			})
			row.status = summary.status as WorkflowRunStatus
			row.updatedAt = now.toISOString()
			if (terminalWorkflowStatuses.has(row.status) && !row.completedAt) {
				row.completedAt = row.updatedAt
			}
			if (write.failure) {
				row.lastError = write.failure.message
				row.retryHint = write.failure.retryHint
			}
			const payload = payloadFromWorkflowInspection(row)
			await projectWorkflowRun({
				env: input.env,
				userId: input.userId,
				id: row.id,
				payload,
				...write,
				now: row.updatedAt,
				completedAt: row.completedAt,
				createdAt: row.createdAt,
			})
		}),
	)
}

export class DynamicCallableWorkflowBase extends WorkflowEntrypoint<
	Env,
	DynamicCallableWorkflowPayload | McpTaskWorkflowPayload
> {
	constructor(ctx: ExecutionContext, env: Env) {
		super(
			ctx,
			withPackageAppAdmissionWrites(env, (work) => ctx.waitUntil(work)),
		)
	}

	async run(
		event: Readonly<
			WorkflowEvent<DynamicCallableWorkflowPayload | McpTaskWorkflowPayload>
		>,
		step: WorkflowStep,
	) {
		if (event.payload.sourceType === 'mcp-task') {
			const { taskId, runRecord } = event.payload
			return await step.do(
				'execute MCP task once',
				{
					retries: { limit: 0, delay: '1 second' },
					timeout: `${mcpTaskWorkflowTimeoutSeconds} seconds`,
				},
				async () => {
					await dispatchMcpTaskWorkflow(
						this.env,
						event.instanceId,
						taskId,
						async (invocation, prepared) => {
							const { runExecuteToolCall, executeToolOutputSchema } =
								await import('#mcp/tools/execute.ts')
							const output = await runExecuteToolCall({
								env: this.env,
								callerContext: invocation.callerContext,
								loopbackExports: this.ctx.exports,
								args: invocation.args,
								fleetEvidenceSource: invocation.fleetEvidenceSource,
								taskDispatch: {
									prepared,
									runRecord: invocation.runRecord,
									workerDayCreated: invocation.workerDayCreated,
								},
							})
							if (!output.isError)
								z.object(executeToolOutputSchema).parse(
									output.structuredContent,
								)
							return output
						},
						runRecord,
					)
					return { ok: true }
				},
			)
		}
		const payload = validateDynamicCallableWorkflowPayload(event.payload)
		applyDynamicWorkflowSentryScope({
			payload,
			instanceId: event.instanceId,
		})
		const runAt = new Date(payload.runAt)
		if (runAt.getTime() > Date.now()) {
			await step.sleepUntil('wait until dynamic workflow runAt', runAt)
		}
		const typedStep = step as unknown as DynamicCallableWorkflowStep
		// Captured inside a step so replays after interruption reuse the original
		// start time. The clock starts after the scheduled runAt sleep so a
		// workflow queued days ahead does not record days of "runtime".
		const startedAtMs = Number(
			await typedStep.do(
				'capture usage start time',
				workflowStepDoConfig,
				async () => Date.now(),
			),
		)
		await typedStep.do(
			'mark workflow running',
			workflowStepDoConfig,
			async () => {
				await updateWorkflowRunStatus({
					env: this.env,
					id: event.instanceId,
					payload,
					status: 'running',
				})
				return { ok: true }
			},
		)
		let result: JsonValue
		try {
			if (isPackageCheckWorkflow(payload)) {
				result = (await this.runPackageCheck(
					payload,
					event.instanceId,
					typedStep,
				)) as unknown as JsonValue
			} else if (isReconciledPushPublishWorkflow(payload)) {
				result = await this.runReconciledPushPublish(
					payload,
					event.instanceId,
					typedStep,
				)
			} else {
				const runPayload = await this.withRoutedPublishBuild(
					payload,
					typedStep,
					event.instanceId,
				)
				result = await typedStep.do(
					workflowInvokeStepName(runPayload),
					workflowStepDoConfig,
					async (stepCtx) => {
						// An earlier attempt killed before its finish write (CPU or
						// memory limit) left its run row `running`.
						if ((stepCtx?.attempt ?? 1) > 1) {
							// An attempt that never reached its own failure handling
							// (killed or timed out) may still have written out.
							const stopped = await this.stopRetryAfterSideEffect({
								payload: runPayload,
								instanceId: event.instanceId,
								stepCtx,
								runHandle: null,
								error: new Error(
									'An earlier attempt of this step stopped after an external write.',
								),
							})
							const stop = isNonRetryableError(stopped)
							await closeStoppedWorkflowAttemptRuns({
								env: this.env,
								userId: payload.userId,
								workflowId: event.instanceId,
								outcome: stop ? 'failed' : 'retried',
								...(stop
									? {
											failureHint: `It had already made an external write, so Kody did not run the step again (${failedAfterSideEffectErrorCode}).`,
										}
									: {}),
							})
							if (stop) throw stopped
						}
						try {
							if (runPayload.sourceType === 'package') {
								return await this.invokePackageWorkflowExport(
									runPayload,
									event.instanceId,
									stepCtx,
								)
							}
							return await this.invokeInlineWorkflowCode(
								runPayload,
								event.instanceId,
								stepCtx,
							)
						} catch (error) {
							// Suspension stays in force across step retries, so fail the
							// step once instead of waiting out the retry backoff.
							if (isAccountSuspendedError(error)) {
								throw ownerOutcomeWorkflowStepError(error.message, error)
							}
							throw error
						}
					},
				)
			}
		} catch (error) {
			await updateWorkflowRunStatus({
				env: this.env,
				id: event.instanceId,
				payload,
				status: 'errored',
				failure: workflowRunFailureFromError({
					error,
					workflowName: payload.workflowName,
				}),
				completedAt: new Date().toISOString(),
			})
			await closeStoppedWorkflowAttemptRuns({
				env: this.env,
				userId: payload.userId,
				workflowId: event.instanceId,
				outcome: 'failed',
				...(shouldSuggestOffloadingPublish(payload)
					? { failureHint: publishOutsideCloudAdvice() }
					: {}),
				waitUntil: (promise) => this.ctx.waitUntil(promise),
			})
			await this.recordWorkflowRunUsage({
				typedStep,
				payload,
				instanceId: event.instanceId,
				startedAtMs,
				outcome: 'error',
				error,
			})
			throw error
		}
		// The catch above only wraps workflow execution: a failing terminal
		// status write must not relabel a successful run as an error.
		await updateWorkflowRunStatus({
			env: this.env,
			id: event.instanceId,
			payload,
			status: 'complete',
			completedAt: new Date().toISOString(),
		})
		await closeStoppedWorkflowAttemptRuns({
			env: this.env,
			userId: payload.userId,
			workflowId: event.instanceId,
			outcome: 'succeeded',
		})
		await this.recordWorkflowRunUsage({
			typedStep,
			payload,
			instanceId: event.instanceId,
			startedAtMs,
			outcome: 'success',
		})
		return result
	}

	/**
	 * A publish run picks where it builds here, in its own step, so the call
	 * that dispatched it returned without waiting on a context build. The step
	 * outlasts a context build, and is not retried: a second attempt would
	 * start a second build.
	 */
	private async withRoutedPublishBuild(
		payload: DynamicCallableWorkflowPayload,
		typedStep: DynamicCallableWorkflowStep,
		instanceId: string,
	): Promise<DynamicCallableWorkflowPayload> {
		if (
			payload.sourceType !== 'inline' ||
			!isPublishWorkflow(payload) ||
			!isDurablePublishWorkflowCode(payload.code)
		) {
			return payload
		}
		const { packageContext, enqueuedCommit, params } = payload
		const requestedContext =
			typeof params?.['context'] === 'string' ? params['context'] : null
		if (params?.['publish_build_id']) {
			return payload
		}
		if (
			requestedContext === 'cloud' &&
			(!payload.lineage.actor || !packageContext?.sourceId || !enqueuedCommit)
		) {
			return {
				...payload,
				params: {
					...params,
					publish_build_routing: {
						via: 'requested',
						fellBackToCloud: false,
						reason: 'requested_cloud',
						attempts: [],
					},
				},
			}
		}
		if (
			!payload.lineage.actor ||
			!packageContext?.sourceId ||
			!enqueuedCommit
		) {
			return payload
		}
		const sourceId = packageContext.sourceId
		const routed = await typedStep.do(
			'route publish build',
			publishRouteStepDoConfig,
			async () => {
				await setWorkflowProjectionProgress({
					env: this.env,
					userId: payload.userId,
					id: instanceId,
					progress: {
						phase: 'route',
						message: 'Selecting a builder and preparing the commit.',
					},
				}).catch((error: unknown) =>
					console.warn('Could not record build routing', error),
				)
				const { routeDurablePublishBuild } =
					await import('#worker/publish-offload/durable-publish-route.ts')
				try {
					return await routeDurablePublishBuild({
						env: this.env,
						buildWorkflowId: instanceId,
						callerContext: createMcpCallerContext({
							baseUrl: getAppBaseUrl({ env: this.env }),
							executionOrigin: 'background',
							user: await resolveBackgroundMcpUser(
								this.env.APP_DB,
								payload.userId,
							),
							source: await workflowRequestSource(this.env.APP_DB, payload),
						}),
						ownerUserId: payload.userId,
						packageId: packageContext.packageId,
						packageName: packageContext.kodyId,
						sourceId,
						commit: enqueuedCommit,
						requestedContext,
					})
				} catch (error) {
					throw isAccountSuspendedError(error)
						? ownerOutcomeWorkflowStepError(error.message, error)
						: terminalWorkflowStepError(getErrorMessage(error), error)
				}
			},
		)
		if (
			routed &&
			typeof routed === 'object' &&
			'kind' in routed &&
			(routed.kind === 'context' || routed.kind === 'provider') &&
			typeof routed.buildId === 'string'
		) {
			return {
				...payload,
				params: {
					...params,
					publish_build_id: routed.buildId,
					...(routed.build ? { publish_build_contract: routed.build } : {}),
				},
			}
		}
		if (
			routed &&
			typeof routed === 'object' &&
			'kind' in routed &&
			routed.kind === 'cloud'
		) {
			return {
				...payload,
				params: {
					...params,
					...(routed.build ? { publish_build_contract: routed.build } : {}),
					publish_build_routing: {
						via: routed.via,
						fellBackToCloud: routed.fellBackToCloud,
						reason: routed.reason,
						attempts: routed.attempts,
					},
				},
			}
		}
		return payload
	}

	/**
	 * The publish runs once: a retry would repeat a publish that already
	 * failed its checks or ran out of time. A run that dies backs its HEAD off
	 * so the reconcile job does not start it again on the next tick.
	 */
	private async runReconciledPushPublish(
		payload: Extract<DynamicCallableWorkflowPayload, { sourceType: 'inline' }>,
		instanceId: string,
		typedStep: DynamicCallableWorkflowStep,
	): Promise<JsonValue> {
		const {
			backOffReconciledPush,
			publishReconciledPush,
			readReconciledPushPublishParams,
			reconciledPushRefusal,
		} = await import('#worker/jobs/reconciled-push-publish.ts')
		const params = readReconciledPushPublishParams(payload.params)
		let result:
			| Awaited<ReturnType<typeof publishReconciledPush>>
			| PublishDeduplicatedResult
		try {
			result = (await typedStep.do(
				'publish pushed head',
				reconciledPushPublishStepDoConfig,
				async () => {
					const publishResult = await publishReconciledPush({
						env: this.env,
						buildWorkflowId: instanceId,
						userId: payload.userId,
						reportProgress: async (progress) => {
							await setWorkflowProjectionProgress({
								env: this.env,
								userId: payload.userId,
								id: instanceId,
								progress,
							}).catch((error: unknown) =>
								console.warn('Could not record publish progress', error),
							)
						},
						params,
					})
					let result: typeof publishResult | PublishDeduplicatedResult =
						publishResult
					if (publishResult.status === 'superseded' && publishResult.message) {
						const conflict = await classifyPublishWorkflowConflict({
							env: this.env,
							userId: payload.userId,
							message: publishResult.message,
							scope: {
								bindingName: dynamicCallableWorkflowsBindingName,
								packageId: params.package_id,
								sourceId: params.source_id,
								commit: params.commit,
								runId: instanceId,
							},
						})
						result =
							conflict.kind === 'deduped'
								? conflict.result
								: { ...publishResult, message: conflict.message }
					}
					await writePublishWorkflowResult({
						env: this.env,
						userId: payload.userId,
						runId: instanceId,
						result,
						reconciled: true,
					})
					return result
				},
			)) as typeof result
		} catch (error) {
			await typedStep.do(
				'back off pushed head',
				workflowStepDoConfig,
				async () => {
					await backOffReconciledPush({
						env: this.env,
						userId: payload.userId,
						params,
					})
					return { ok: true }
				},
			)
			throw error
		}
		const refusal = reconciledPushRefusal(result)
		if (refusal) {
			throw refusal.platform
				? terminalWorkflowStepError(refusal.reason)
				: ownerOutcomeWorkflowStepError(refusal.reason)
		}
		return result
	}

	/** A built-in `packageCheck` run: each phase is its own durable step. */
	private async runPackageCheck(
		payload: Extract<DynamicCallableWorkflowPayload, { sourceType: 'inline' }>,
		instanceId: string,
		typedStep: DynamicCallableWorkflowStep,
	) {
		const { runPackageCheckWorkflow, readPackageCheckRunParams } =
			await import('./package-check-run.ts')
		const callerContext = createMcpCallerContext({
			baseUrl: getAppBaseUrl({ env: this.env }),
			executionOrigin: 'background',
			user: await resolveBackgroundMcpUser(this.env.APP_DB, payload.userId),
			storageContext: null,
			source: await workflowRequestSource(this.env.APP_DB, payload),
		})
		const { packageContext, enqueuedCommit } = payload
		if (packageContext?.sourceId && enqueuedCommit) {
			return await typedStep.do(
				'check saved commit',
				workflowStepDoConfig,
				async () => {
					const { runCommitCheck } = await import('./build-commit-check.ts')
					const request = callerContext.request
					if (!request || request.org.id !== payload.userId)
						throw ownerOutcomeWorkflowStepError(
							'The repository is unavailable.',
						)
					try {
						return await runCommitCheck(this.env, request, instanceId, {
							packageId: packageContext.packageId,
							sourceId: packageContext.sourceId!,
							commit: enqueuedCommit,
							...(typeof payload.params?.gitRef === 'string'
								? { gitRef: payload.params.gitRef }
								: {}),
							...(typeof payload.params?.rerunOf === 'string'
								? { rerunOf: payload.params.rerunOf }
								: {}),
						})
					} catch (error) {
						if (error instanceof McpCallerError)
							throw ownerOutcomeWorkflowStepError(error.message)
						throw error
					}
				},
			)
		}
		return await runPackageCheckWorkflow({
			waitUntil: (work) => this.ctx.waitUntil(work),
			env: this.env,
			userId: payload.userId,
			workflowId: instanceId,
			params: readPackageCheckRunParams(payload.params),
			request: callerContext.request ?? null,
			step: async (name, run) =>
				(await typedStep.do(
					name,
					workflowStepDoConfig,
					async () => (await run()) as JsonValue,
				)) as never,
			reportProgress: async (progress) => {
				await setWorkflowProjectionProgress({
					env: this.env,
					userId: payload.userId,
					id: instanceId,
					progress,
				})
			},
		})
	}

	private async recordWorkflowRunUsage(input: {
		typedStep: DynamicCallableWorkflowStep
		payload: DynamicCallableWorkflowPayload
		instanceId: string
		startedAtMs: number
		outcome: 'success' | 'error'
		error?: unknown
	}) {
		if (!input.payload.userId) return
		// Emitted inside a step so a replayed run() returns the cached result
		// instead of recording the event again. The outcome is part of the step
		// name so cached results from one path can never shadow the other.
		const errorName =
			input.outcome === 'error' ? usageErrorNameFromUnknown(input.error) : ''
		await input.typedStep.do(
			`record workflow usage (${input.outcome})`,
			workflowStepDoConfig,
			async () => {
				await recordUsage(this.env, {
					userId: input.payload.userId,
					eventType: 'workflow_run',
					entityId: input.instanceId,
					durationMs: Date.now() - input.startedAtMs,
					outcome: input.outcome,
					...(errorName ? { errorName } : {}),
					actorUserId: '',
					automationSource: 'schedule',
				})
				return { ok: true }
			},
		)
	}

	/**
	 * Keep the source's reconcile horizon open after a publish, so a newer
	 * push that is not followed by its own publish is published by the next
	 * reconcile tick instead of waiting for the daily backstop.
	 */
	private async markPublishSourcePendingReconcile(input: {
		userId: OwnerId
		sourceId: string | null | undefined
	}) {
		const { userId, sourceId } = input
		if (!sourceId) return
		try {
			await markEntitySourcePendingExternalReconcile(this.env.APP_DB, {
				id: sourceId,
				userId,
				tokenExpiresAt: new Date().toISOString(),
			})
		} catch (error) {
			console.warn(
				'durable publish reconcile mark failed; newest HEAD may wait for the daily reconcile backstop',
				{
					sourceId,
					error: getErrorMessage(error),
				},
			)
		}
	}

	private async markRetryableWorkflowRunIgnored(input: {
		userId: OwnerId
		runId: string | undefined
		willRetry: boolean
	}) {
		if (!input.willRetry || !input.runId) return
		try {
			await updateRunErrorTriage({
				env: this.env,
				userId: input.userId,
				runId: input.runId,
				errorTriage: 'ignored',
				triageNote: workflowStepWillRetryTriageNote,
			})
		} catch (error) {
			console.warn('workflow-run-retry-triage-failed', error)
		}
	}

	/**
	 * The step attempt's run, where its external writes are counted. The row
	 * must exist before a write can land on it. `safeToRepeat` skips counting.
	 */
	private async workflowStepRunId(
		payload: DynamicCallableWorkflowPayload,
		runHandle: RunRecordHandle | null,
	) {
		if (payload.safeToRepeat || !runHandle) return null
		await ensureRunRecordStarted({ env: this.env, handle: runHandle })
		return runHandle.id
	}

	/**
	 * Recorded external writes turn the step error terminal
	 * (`failed_after_side_effect`) and trigger an `ops.alert` attempt.
	 * `safeToRepeat` keeps normal retries for steps safe to run again.
	 */
	private async stopRetryAfterSideEffect(input: {
		payload: DynamicCallableWorkflowPayload
		instanceId: string
		stepCtx: WorkflowStepAttemptContext | undefined
		runHandle: RunRecordHandle | null
		error: unknown
	}): Promise<unknown> {
		if (input.payload.safeToRepeat || isAccountSuspendedError(input.error)) {
			return input.error
		}
		const { count: effectCount, writes } = await readWorkflowStepExternalWrites(
			{
				env: this.env,
				userId: input.payload.userId,
				workflowId: input.instanceId,
				runId: input.runHandle?.id ?? null,
			},
		)
		if (effectCount === 0) return input.error
		const message = `${failedAfterSideEffectErrorCode}: this workflow step failed after ${effectCount} external write(s), so Kody did not retry it from the start. ${getErrorMessage(input.error)}`
		if (input.runHandle) {
			input.runHandle.context = {
				...input.runHandle.context,
				metadata: {
					...input.runHandle.context.metadata,
					failed_after_side_effect: true,
					side_effect_count: effectCount,
					side_effect_writes: writes,
				},
			}
		}
		this.ctx.waitUntil(
			alertWorkflowFailedAfterSideEffect({
				env: this.env,
				userId: input.payload.userId,
				workflowId: input.instanceId,
				workflowName: input.payload.workflowName,
				step: workflowInvokeStepName(input.payload),
				attempt: input.stepCtx?.attempt ?? 1,
				effectCount,
				writes,
				errorMessage: getErrorMessage(input.error),
			}).catch((error: unknown) => {
				console.warn(
					'workflow-effect-alert-failed: no ops alert was filed for this failed-after-side-effect run',
					error,
				)
			}),
		)
		return terminalWorkflowStepError(message, input.error)
	}

	private async invokePackageWorkflowExport(
		payload: Extract<DynamicCallableWorkflowPayload, { sourceType: 'package' }>,
		instanceId: string,
		stepCtx?: WorkflowStepAttemptContext,
	): Promise<JsonValue> {
		const sourceRevision = payloadSourceRevision(payload)
		const enqueuedCommit = payload.enqueuedCommit ?? null
		const pinnedCommit = sourceRevision === 'pinned' ? enqueuedCommit : null
		const runMetadata: Record<string, unknown> = {
			sourceType: 'package',
			exportName: payload.exportName,
			...(stepCtx?.attempt != null
				? { workflow_step_attempt: stepCtx.attempt }
				: {}),
			source_revision: sourceRevision,
			...(enqueuedCommit ? { enqueued_commit: enqueuedCommit } : {}),
		}
		const runHandle = beginRunRecord({
			env: this.env,
			userId: payload.userId,
			context: {
				surface: 'workflow',
				name: payload.workflowName,
				packageId: payload.packageId,
				kodyId: payload.kodyId,
				sourceId: payload.sourceId,
				workflowId: instanceId,
				idempotencyKey: payload.idempotencyKey,
				startedBy: workflowStartedBy(payload),
				metadata: runMetadata,
			},
			waitUntil: (promise) => {
				this.ctx.waitUntil(promise)
			},
		})
		let logs: Array<string> | undefined
		try {
			// Ephemeral + raised timeout: Workflow step.do already caches
			// successful results. Keyed invoke would replay a sandbox timeout
			// on retry (~ms) instead of re-executing. The background budget
			// replaces the 90s interactive export cap.
			const response = await invokePackageExport({
				env: this.env,
				baseUrl: getAppBaseUrl({
					env: this.env,
				}),
				token: {
					tokenId: packageWorkflowTokenId,
					userId: payload.userId,
					packageId: payload.packageId,
					exportNames: [payload.exportName],
					request: await workflowRequestSource(this.env.APP_DB, payload),
				},
				request: {
					packageIdOrKodyId: payload.packageId,
					exportName: payload.exportName,
					params: payload.params,
					idempotencyKey: null,
					source: packageWorkflowInvocationSource,
					topic: payload.workflowName,
				},
				ephemeral: true,
				executorTimeoutMs: backgroundExecutorTimeoutMs,
				executionTarget: {
					kind: 'workflow' as const,
					exportName: payload.exportName,
					execution: payload.execution ?? null,
				},
				parentRunHandle: runHandle,
				workflowStepRunId: await this.workflowStepRunId(payload, runHandle),
				sourceRevision: {
					pinnedCommit,
					// Per-attempt provenance, captured before any sandbox work.
					onResolved: (resolvedCommit) => {
						if (!runHandle) return
						const changed =
							enqueuedCommit != null && resolvedCommit !== enqueuedCommit
						// A refused pinned attempt ran nothing, so it records no
						// published commit; the commit it found stays in metadata.
						const refused = pinnedCommit != null && changed
						runHandle.context = {
							...runHandle.context,
							publishedCommit: refused ? null : resolvedCommit,
							metadata: {
								...runMetadata,
								...(changed
									? {
											source_revision_changed: true,
											resolved_commit: resolvedCommit,
										}
									: {}),
							},
						}
					},
				},
			})
			logs = readWorkflowInvocationLogs(response.body)
			const errorCode = readWorkflowInvocationErrorCode(response)
			if (errorCode === accountSuspendedErrorCode) {
				throw new AccountSuspendedError()
			}
			if (errorCode === sourceRevisionChangedErrorCode) {
				// A retry would hit the same moved revision; fail the step once.
				throw ownerOutcomeWorkflowStepError(
					getWorkflowInvocationErrorMessage(response),
				)
			}
			if (response.status < 200 || response.status >= 300) {
				throwWorkflowInvocationFailure(response)
			}
			const result = {
				status: response.status,
				body: toJsonSafeValue(response.body),
			}
			await finishRunRecord({
				env: this.env,
				handle: runHandle,
				status: 'success',
				logs,
				result: response.body['result'],
			})
			return result
		} catch (caught) {
			// Suspension becomes NonRetryableError in the step wrapper — leave
			// that run open, like a moved pinned revision. Other failures still
			// retry up to the step limit, unless the step already wrote out.
			const error = await this.stopRetryAfterSideEffect({
				payload,
				instanceId,
				stepCtx,
				runHandle,
				error: caught,
			})
			const willRetry = attemptWillRetry(error, stepCtx)
			await finishRunRecord({
				env: this.env,
				handle: runHandle,
				status: 'error',
				logs,
				error,
				// Only the attempt that ends the workflow notifies subscribers.
				skipErrorSubscriptions: willRetry,
			})
			await this.markRetryableWorkflowRunIgnored({
				userId: payload.userId,
				runId: runHandle?.id,
				willRetry,
			})
			throw error
		}
	}

	private async invokeInlineWorkflowCode(
		payload: Extract<DynamicCallableWorkflowPayload, { sourceType: 'inline' }>,
		instanceId: string,
		stepCtx?: WorkflowStepAttemptContext,
	): Promise<JsonValue> {
		if (payload.packageContext === undefined) {
			throw new Error(
				'Inline workflow payload is missing required package security context.',
			)
		}
		// This stays lazy because run-kody-registry imports package-workflows to
		// expose workflow helpers to executed modules.
		const { runModuleWithRegistry } = await import('#mcp/run-kody-registry.ts')
		const waitUntil = (promise: Promise<unknown>) => {
			this.ctx.waitUntil(promise)
		}
		const callerContext = createMcpCallerContext({
			baseUrl: getAppBaseUrl({
				env: this.env,
			}),
			executionOrigin: 'background',
			user: await resolveBackgroundMcpUser(this.env.APP_DB, payload.userId),
			storageContext: payload.packageContext
				? {
						sessionId: null,
						appId: payload.packageContext.packageId,
						packageId: payload.packageContext.packageId,
						storageId: null,
					}
				: null,
			source: await workflowRequestSource(this.env.APP_DB, payload),
		})
		const runHandle = beginRunRecord({
			env: this.env,
			userId: payload.userId,
			request: callerContext.request,
			context: {
				surface: 'workflow',
				name: payload.workflowName,
				// A failed run must name its package and commit on its own: the
				// workflow projection that also holds them is pruned separately.
				...(payload.packageContext
					? {
							packageId: payload.packageContext.packageId,
							kodyId: payload.packageContext.kodyId,
							sourceId: payload.packageContext.sourceId ?? null,
						}
					: {}),
				workflowId: instanceId,
				storageId: null,
				idempotencyKey: payload.idempotencyKey,
				startedBy: workflowStartedBy(payload),
				metadata: {
					sourceType: 'inline',
					...(stepCtx?.attempt != null
						? { workflow_step_attempt: stepCtx.attempt }
						: {}),
					...(payload.enqueuedCommit
						? { enqueued_commit: payload.enqueuedCommit }
						: {}),
				},
			},
			waitUntil,
		})
		let logs: Array<string> | undefined
		const durablePublish =
			isPublishWorkflow(payload) && isDurablePublishWorkflowCode(payload.code)
		const reportPublishProgress = async (phase: string, message: string) => {
			await setWorkflowProjectionProgress({
				env: this.env,
				userId: payload.userId,
				id: instanceId,
				progress: { phase, message },
			}).catch((error: unknown) =>
				reportHandledError('publish-progress', error),
			)
		}
		try {
			const result = await runModuleWithRegistry(
				this.env,
				callerContext,
				payload.code,
				durablePublish && payload.enqueuedCommit
					? { ...payload.params, expected_head: payload.enqueuedCommit }
					: payload.params,
				{
					packageContext: payload.packageContext,
					executorTimeoutMs: backgroundExecutorTimeoutMs,
					runSurface: 'workflow',
					workflowStepRunId: await this.workflowStepRunId(payload, runHandle),
					// A durable publish reports its phases on the run, where
					// packageRunResult shows them to whoever is polling.
					...(durablePublish
						? {
								platformCode: true,
								buildWorkflowId: instanceId,
								onConsole: (
									await import('#worker/run-records/build-progress.ts')
								).buildConsoleReporter(
									this.env,
									payload.userId,
									instanceId,
									runHandle?.id,
								),
								reportProgress: async (update: McpProgressUpdate) => {
									if (!update.message) return
									await reportPublishProgress(
										update.phase ?? 'publish',
										update.message,
									)
								},
							}
						: {}),
				},
			)
			logs = result.logs
			if (result.error) {
				const message = getErrorMessage(result.error)
				const terminalIndex = message.indexOf(terminalInlineWorkflowErrorPrefix)
				if (isTransientDurableObjectResetError(result.error)) {
					throw new Error(message)
				}
				if (terminalIndex !== -1) {
					throw ownerOutcomeWorkflowStepError(
						message.slice(
							terminalIndex + terminalInlineWorkflowErrorPrefix.length,
						),
					)
				}
				// This is Kody's own publish wrapper, not user-authored code.
				if (durablePublish) throw durablePublishFailure(message, result)
				throw new UserCodeError(message)
			}
			let value = toJsonSafeValue(result.result) as JsonValue
			if (durablePublish) {
				// The full answer, refusals included, is read with
				// packageRunResult: the compact result below drops the manifest,
				// dependents, and hints, and a refusal fails the run.
				await writePublishWorkflowResult({
					env: this.env,
					userId: payload.userId,
					runId: instanceId,
					result: value,
				})
				const refusal = durablePublishRefusalReason(value)
				if (refusal) {
					throw durablePublishFailedOnPlatform(value)
						? terminalWorkflowStepError(refusal)
						: ownerOutcomeWorkflowStepError(refusal)
				}
				const publish = compactDurablePublishResult(
					value,
					payload.enqueuedCommit ?? null,
				)
				if (runHandle) {
					runHandle.context = {
						...runHandle.context,
						publishedCommit: publish.published_commit,
					}
				}
				value = publish as unknown as JsonValue
			}
			await finishRunRecord({
				env: this.env,
				handle: runHandle,
				status: 'success',
				logs,
				result: value,
			})
			return value
		} catch (caught) {
			let error = caught
			if (durablePublish && !isAccountSuspendedError(error)) {
				const errorMessage = getErrorMessage(error)
				const conflict = isPublishConcurrencyCallerMessage(errorMessage)
					? await classifyPublishWorkflowConflict({
							env: this.env,
							userId: payload.userId,
							message: errorMessage,
							scope:
								payload.packageContext?.sourceId && payload.enqueuedCommit
									? {
											bindingName: dynamicCallableWorkflowsBindingName,
											packageId: payload.packageContext.packageId,
											sourceId: payload.packageContext.sourceId,
											commit: payload.enqueuedCommit,
											runId: instanceId,
										}
									: null,
						})
					: null
				if (conflict?.kind === 'deduped') {
					await writePublishWorkflowResult({
						env: this.env,
						userId: payload.userId,
						runId: instanceId,
						result: conflict.result,
					})
					await finishRunRecord({
						env: this.env,
						handle: runHandle,
						status: 'success',
						logs,
						result: conflict.result,
					})
					return conflict.result
				}
				const state = await describeDurablePublishState({
					env: this.env,
					userId: payload.userId,
					sourceId: payload.packageContext?.sourceId,
					commit: payload.enqueuedCommit,
				})
				const resetMessage =
					getDurableObjectIsolateResourceLimitResetMessage(error)
				const causeMessage =
					publishComputeLimitCauseMessage(error) ?? resetMessage
				const reason =
					conflict?.message ??
					(causeMessage && !errorMessage.includes(causeMessage)
						? `${errorMessage} Caused by: ${causeMessage}`
						: errorMessage)
				const message = `Publish workflow: ${reason} ${state}`
				if (conflict) {
					// Without a verified same-commit winner, report the pinned
					// conflict and let reconcile check the current HEAD.
					await this.markPublishSourcePendingReconcile({
						userId: payload.userId,
						sourceId: payload.packageContext?.sourceId,
					})
					error = ownerOutcomeWorkflowStepError(message, error)
				} else if (
					(isNonRetryableError(error) && isMcpCallerError(error)) ||
					isPublishUserComputeLimitFailure(error)
				) {
					// The package's own work ran out of compute: retrying the same
					// tree hits the limit again, and it is the owner's outcome.
					error = ownerOutcomeWorkflowStepError(message, error)
				} else {
					error =
						isNonRetryableError(error) ||
						resetMessage ||
						isPublishComputeLimitMessage(message)
							? terminalWorkflowStepError(message)
							: new Error(message, { cause: error })
				}
			}
			const failure = await this.stopRetryAfterSideEffect({
				payload,
				instanceId,
				stepCtx,
				runHandle,
				error,
			})
			const willRetry = attemptWillRetry(failure, stepCtx)
			await finishRunRecord({
				env: this.env,
				handle: runHandle,
				status: 'error',
				logs,
				// The owner's alert for a publish that ran out of time or compute
				// names the build-outside-cloud path.
				error:
					!willRetry && isPublishComputeFailure(payload, failure)
						? new Error(
								`${getErrorMessage(failure)} ${publishOutsideCloudAdvice()}`,
							)
						: failure,
				skipErrorSubscriptions: willRetry,
			})
			if (durablePublish && willRetry) {
				await reportPublishProgress(
					'retry',
					stepCtx?.attempt != null
						? 'Publish attempt ' +
								stepCtx.attempt +
								' failed. Waiting to retry.'
						: 'Publish failed. Waiting to retry.',
				)
			}
			await this.markRetryableWorkflowRunIgnored({
				userId: payload.userId,
				runId: runHandle?.id,
				willRetry,
			})
			throw failure
		}
	}
}

export const DynamicCallableWorkflow = Sentry.instrumentWorkflowWithSentry(
	(env: Env) => buildSentryOptions(env),
	DynamicCallableWorkflowBase,
)
