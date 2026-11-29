// effect-edge: DynamicCallableWorkflow is a WorkflowEntrypoint whose run() and step callbacks must return Promises
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	OutboundCallError,
	outboundCause,
	r2,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	type AutomationExecution,
	automationExecutionSchema,
	parseAutomationExecution,
} from '#worker/execution-contexts/automation-execution-schema.ts'
import { isExecutionContextsEnabledFor } from '#worker/execution-contexts/flag.ts'
import { isoTimestampDayKey } from '@kody-internal/shared/date-keys.ts'
import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import {
	toJsonSafeValue,
	type JsonValue,
} from '@kody-internal/shared/json-safe-value.ts'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import * as Sentry from '@sentry/cloudflare'
import {
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep,
} from 'cloudflare:workers'
import { NonRetryableError } from 'cloudflare:workflows'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { backgroundExecutorTimeoutMs } from '#mcp/executor-budgets.ts'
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
import { isMcpCallerError, McpCallerError } from '#mcp/caller-error.ts'
import { packageWorkflowInvocationSource } from './package-invocation-sources.ts'
import { resolveSavedPackageRef } from '#worker/package-registry/repo.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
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
	publishOutsideCloudAdvice,
} from '#worker/repo/isolated-runner-limit-message.ts'
import {
	beginRunRecord,
	closeStoppedWorkflowAttemptRuns,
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
import { packageRunResultKey } from '#worker/repo/package-run-staging-keys.ts'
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
import { runRecordMaxPageSize } from '#worker/run-records/types.ts'
import {
	getDurableObjectIsolateResourceLimitResetMessage,
	isTransientDurableObjectResetError,
} from '#worker/durable-object-reset-retry.ts'
import { UserCodeError } from '#worker/user-code-error.ts'
import { inlineWorkflowNameFallback } from '#universal/workflow-display.ts'
import {
	activeWorkflowStatusValues,
	terminalWorkflowStatusValues,
	type WorkflowRunStatus,
	terminalInlineWorkflowErrorPrefix,
} from './workflow-statuses.ts'
import { applyDynamicWorkflowSentryScope } from './package-workflows-sentry.ts'
import {
	compactDurablePublishResult,
	durablePublishFailedOnPlatform,
	durablePublishRefusalReason,
	describeDurablePublishState,
	isDurablePublishWorkflowCode,
} from './durable-publish-result.ts'

const squashCause = (cause: Cause.Cause<unknown>) => {
	const error = Cause.squash(cause)
	return error instanceof OutboundCallError ? outboundCause(error) : error
}

const nowIso = Effect.map(DateTime.now, DateTime.formatIso)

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
	  }

/** The payload fields a run projection or instance id reads; no lineage. */
type WorkflowPayloadFields =
	DynamicCallableWorkflowPayload extends infer Payload
		? Payload extends unknown
			? Omit<Payload, 'lineage'>
			: never
		: never

export type WorkflowRunInspection = {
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
const workflowRequestSource = Effect.fnUntraced(function* (
	db: D1Database,
	payload: DynamicCallableWorkflowPayload,
): Effect.fn.Return<RequestSource, unknown> {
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
	const binding = yield* legacy('loadLiveOrgBindingForOrg', () =>
		loadLiveOrgBindingForOrg(db, actorId, orgId),
	)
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
})

/** The stored role narrowed to the live one; never raised above enqueue time. */
function liveStarterMembership(
	stored: RequestLineage['membership'],
	liveRole: OrgRole | null,
): RequestLineage['membership'] {
	if (!stored) return stored
	if (!liveRole) return null
	if (stored.role === liveRole || liveRole === 'owner') return stored
	if (liveRole === 'admin' && stored.role !== 'owner') return stored
	if (stored.role === 'owner' || stored.role === 'admin') {
		return { role: liveRole }
	}
	// Member and Billing do not cover each other: keep only live grants.
	return null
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
const workflowStatusRefreshTtlMs = 30_000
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

function workflowInvocationFailure(response: {
	status: number
	body: Record<string, unknown>
}) {
	const message = getWorkflowInvocationErrorMessage(response)
	if (isPackageWorkflowUserCodeFailure(response)) {
		return new UserCodeError(message)
	}
	return new Error(message)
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
			? DateTime.toDateUtc(DateTime.nowUnsafe())
			: typeof runAt === 'string'
				? new Date(runAt)
				: runAt
	if (Number.isNaN(date.getTime())) {
		throw new Error('runAt must be a valid date or ISO string.')
	}
	return date.toISOString()
}

export function normalizePackageWorkflowParams(
	params: PackageWorkflowParams | null | undefined,
) {
	if (params == null) return undefined
	if (typeof params !== 'object' || Array.isArray(params)) {
		throw new Error('workflow params must be a JSON object when provided.')
	}
	const paramsJson = JSON.stringify(params)
	if (
		new TextEncoder().encode(paramsJson).byteLength >
		maxPackageWorkflowParamsJsonBytes
	) {
		throw new Error(
			`workflow params must be ${maxPackageWorkflowParamsJsonBytes} bytes or less when serialized.`,
		)
	}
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

export const createPackageWorkflowInstanceId = Effect.fn(
	'package-workflows.createPackageWorkflowInstanceId',
)(function* (input: {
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
	return `pkgwf-${(yield* legacy('sha256Base64Url', () => sha256Base64Url(canonical))).slice(0, 43)}`
})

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

const readWorkflowInstanceSummary = Effect.fnUntraced(function* (
	instance: WorkflowInstance,
): Effect.fn.Return<{ id: string; status?: string }, unknown> {
	const status = yield* legacy('instance.status', () => instance.status())
	return {
		id: instance.id,
		status: typeof status?.status === 'string' ? status.status : undefined,
	}
})

const getExistingWorkflowInstance = Effect.fnUntraced(function* (
	workflow: Workflow<DynamicCallableWorkflowPayload>,
	id: string,
) {
	return yield* legacy('workflow.get', () => workflow.get(id)).pipe(
		Effect.flatMap(readWorkflowInstanceSummary),
		Effect.catchCause((cause) =>
			isMissingWorkflowInstanceError(squashCause(cause))
				? Effect.succeed(null)
				: Effect.failCause(cause),
		),
	)
})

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
		enqueuedCommit: projection.enqueuedCommit ?? null,
		sourceRevision: projection.sourceRevision ?? null,
		progress: projection.progress ?? null,
	}
}

/**
 * RunLog-only idempotency lookup (binding-scoped; excludes `creating`).
 */
export const findWorkflowRunByIdempotencyKey = Effect.fn(
	'package-workflows.findWorkflowRunByIdempotencyKey',
)(function* (input: {
	env: Pick<Env, 'RUN_LOG'>
	userId: OwnerId
	idempotencyKey: string
	bindingName?: WorkflowBindingName
}): Effect.fn.Return<WorkflowRunInspection | null, unknown> {
	const trimmedKey = input.idempotencyKey.trim()
	if (!trimmedKey) return null
	const bindingName = input.bindingName ?? dynamicCallableWorkflowsBindingName
	const projection = yield* legacy(
		'findWorkflowProjectionByIdempotencyKey',
		() =>
			findWorkflowProjectionByIdempotencyKey({
				env: input.env as Env,
				userId: input.userId,
				idempotencyKey: trimmedKey,
				bindingName,
			}),
	)
	return projection
		? mapWorkflowProjectionToInspection(projection, input.userId)
		: null
})

const getWorkflowRunForUser = Effect.fnUntraced(function* (input: {
	env: Pick<Env, 'RUN_LOG'>
	userId: OwnerId
	id: string
}): Effect.fn.Return<WorkflowRunInspection | null, unknown> {
	const projection = yield* legacy('getWorkflowProjection', () =>
		getWorkflowProjection({
			env: input.env as Env,
			userId: input.userId,
			id: input.id,
		}),
	)
	return projection
		? mapWorkflowProjectionToInspection(projection, input.userId)
		: null
})

/**
 * A packageCheck or packagePublishExternalPush run Kody dispatched, for
 * whoever follows it (packageRunResult). Null for any other workflow run.
 */
export const getPackageRunForUser = Effect.fn(
	'package-workflows.getPackageRunForUser',
)(function* (input: {
	env: Pick<Env, 'DYNAMIC_CALLABLE_WORKFLOWS' | 'RUN_LOG'>
	userId: OwnerId
	id: string
}): Effect.fn.Return<
	{
		status: WorkflowRunStatus
		progress: WorkflowProjectionProgress | null
		lastError: string | null
	} | null,
	unknown
> {
	const env = input.env as Env
	const projection = yield* legacy('getWorkflowProjection', () =>
		getWorkflowProjection({
			env,
			userId: input.userId,
			id: input.id,
		}),
	)
	if (
		!projection ||
		projection.sourceType !== 'inline' ||
		!packageRunWorkflowNames.has(projection.workflowName ?? '')
	) {
		return null
	}
	const run = mapWorkflowProjectionToInspection(projection, input.userId)
	// The engine can stop a run without the run writing its own end.
	yield* refreshListedWorkflowRunStatuses({
		env,
		userId: input.userId,
		rows: [run],
		forceRefresh: false,
	})
	// A run still being created has a reservation and no engine status yet.
	const status =
		run.status ?? (projection.status === 'creating' ? 'queued' : null)
	return status
		? { status, progress: run.progress, lastError: run.lastError }
		: null
})

function buildWorkflowProjectionUpsert(input: {
	id: string
	payload: WorkflowPayloadFields
	status: string | null
	now?: string
	lastError?: string | null
	completedAt?: string | null
	createdAt?: string | null
}): WorkflowProjectionUpsertInput {
	const now = input.now ?? DateTime.formatIso(DateTime.nowUnsafe())
	const provenance = workflowPayloadProvenance(input.payload)
	return {
		id: input.id,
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
		lastError: input.lastError ?? null,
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

const createInlineWorkflowInstanceId = Effect.fnUntraced(function* (input: {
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
	return `dynwf-${(yield* legacy('sha256Base64Url', () => sha256Base64Url(canonical))).slice(0, 43)}`
})

const createDynamicCallableWorkflowInstanceId = Effect.fnUntraced(function* (
	payload: WorkflowPayloadFields,
	options?: {
		includeRunAt?: boolean
	},
) {
	if (payload.sourceType === 'package') {
		return yield* createPackageWorkflowInstanceId({ ...payload, options })
	}
	return yield* createInlineWorkflowInstanceId({ ...payload, options })
})

function isTerminalWorkflowStatus(status: string | null | undefined): boolean {
	return status != null && terminalWorkflowStatuses.has(status)
}

const projectWorkflowRun = Effect.fnUntraced(function* (input: {
	env: Pick<Env, 'RUN_LOG'>
	userId: OwnerId
	id: string
	payload: WorkflowPayloadFields
	status: string | null
	now?: string
	lastError?: string | null
	completedAt?: string | null
	createdAt?: string | null
}) {
	const env = input.env as Env
	const existing = yield* legacy('getWorkflowProjection', () =>
		getWorkflowProjection({
			env,
			userId: input.userId,
			id: input.id,
		}),
	)
	// Terminal stickiness: a later queued/running/creating write must not
	// regress cancelled/complete/errored/terminated projections.
	if (
		isTerminalWorkflowStatus(existing?.status) &&
		input.status != null &&
		!isTerminalWorkflowStatus(input.status)
	) {
		return
	}
	const projection = buildWorkflowProjectionUpsert({
		id: input.id,
		payload: input.payload,
		status: input.status,
		now: input.now,
		lastError: input.lastError,
		completedAt: input.completedAt,
		createdAt: input.createdAt ?? existing?.createdAt ?? null,
	})
	yield* legacy('upsertWorkflowProjection', () =>
		upsertWorkflowProjection({
			env,
			userId: input.userId,
			projection,
		}),
	)
})

const updateWorkflowRunStatus = Effect.fnUntraced(function* (input: {
	env: Pick<Env, 'RUN_LOG'>
	id: string
	payload: WorkflowPayloadFields
	status: string
	lastError?: string | null
	completedAt?: string | null
}) {
	yield* projectWorkflowRun({
		env: input.env,
		userId: input.payload.userId,
		id: input.id,
		payload: input.payload,
		status: input.status,
		lastError: input.lastError,
		completedAt: input.completedAt,
	})
})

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

const resolveWorkflowPayload = Effect.fnUntraced(function* (input: {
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
}): Effect.fn.Return<DynamicCallableWorkflowPayload, unknown> {
	const body = input.body as PackageWorkflowCreateInput &
		Record<string, unknown>
	const { code, exportName } = assertWorkflowCreateBodyShape(input.body)
	const execution = yield* resolveWorkflowExecution({
		db: input.env.APP_DB,
		raw: body.execution,
		code,
		lineage: input.lineage,
		orgId: input.userId,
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
	const savedPackage = yield* legacy('resolveSavedPackageRef', () =>
		resolveSavedPackageRef(input.env.APP_DB, {
			userId: input.userId,
			ref: packageIdOrKodyId,
		}),
	)
	if (!savedPackage) {
		throw new Error(
			`Package "${packageIdOrKodyId}" was not found or is not owned by the current user.`,
		)
	}
	const sourceRevision = input.body.sourceRevision ?? 'latest'
	// Enqueue provenance: the revision an attempt would run if it started now.
	const sourceRow = yield* legacy('getEntitySourceByIdForUser', () =>
		getEntitySourceByIdForUser(input.env.APP_DB, {
			id: savedPackage.sourceId,
			userId: input.userId,
		}),
	)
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
	})
})

/**
 * `workflows.create({ execution })`: same rules as an automation's setting.
 * Checked at enqueue so a flag-off or malformed setting fails up front.
 */
const resolveWorkflowExecution = Effect.fnUntraced(function* (input: {
	db: D1Database
	raw: unknown
	code: string | null | undefined
	lineage: RequestLineage
	orgId: string
}): Effect.fn.Return<AutomationExecution | null, unknown> {
	if (input.raw === undefined || input.raw === null) return null
	if (input.code) {
		throw new Error(
			'workflows.create execution needs exportName: an execution context runs a package export, not inline code.',
		)
	}
	const parsed = automationExecutionSchema.safeParse(input.raw)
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
	const actorId = input.lineage.actor?.userId ?? null
	if (
		!actorId ||
		!(yield* legacy('isExecutionContextsEnabledFor', () =>
			isExecutionContextsEnabledFor(input.db, actorId, input.orgId),
		))
	) {
		throw new Error(
			'workflows.create execution needs the execution-contexts feature, which is not enabled for you. Omit execution to run on Kody cloud.',
		)
	}
	return parsed.data
})

export const createDynamicCallableWorkflow = Effect.fn(
	'package-workflows.createDynamicCallableWorkflow',
)(function* (input: {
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
}): Effect.fn.Return<PackageWorkflowCreateResult, unknown> {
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
	if (rerunOf && !idempotencyKeyInput) {
		throw new Error('rerunOf requires an idempotency key.')
	}
	if (idempotencyKeyInput) {
		const existingRun = yield* findWorkflowRunByIdempotencyKey({
			env,
			userId: input.userId,
			idempotencyKey: idempotencyKeyInput,
			bindingName: dynamicCallableWorkflowsBindingName,
		})
		if (existingRun && existingRun.id !== rerunOf) {
			return createWorkflowCreateResultFromRow(existingRun)
		}
	}
	const payload = yield* resolveWorkflowPayload(input)
	// An explicit idempotency key must single-flight even before the RunLog
	// projection row is written, so its engine id is deterministic: the base
	// id for a first run, or one derived from the run it replaces.
	const id = yield* createDynamicCallableWorkflowInstanceId(
		rerunOf
			? {
					...payload,
					idempotencyKey: `${idempotencyKeyInput}:rerun-of:${rerunOf}`,
				}
			: payload,
		{ includeRunAt: !idempotencyKeyInput },
	)
	const existing = yield* getExistingWorkflowInstance(workflowBinding, id)
	if (existing) {
		yield* projectWorkflowRun({
			env,
			userId: input.userId,
			id,
			payload,
			status: existing.status ?? null,
		})
		if (idempotencyKeyInput) {
			const projectedRun = yield* findWorkflowRunByIdempotencyKey({
				env,
				userId: input.userId,
				idempotencyKey: idempotencyKeyInput,
				bindingName: dynamicCallableWorkflowsBindingName,
			})
			if (projectedRun) return createWorkflowCreateResultFromRow(projectedRun)
		}
		return createWorkflowCreateResult({ summary: existing, payload })
	}

	const reservationProjection = buildWorkflowProjectionUpsert({
		id,
		payload,
		status: creatingWorkflowProjectionStatus,
	})
	const reservation = yield* legacy('reserveWorkflowProjectionSlot', () =>
		reserveWorkflowProjectionSlot({
			env,
			userId: input.userId,
			projection: reservationProjection,
		}),
	)
	if (!reservation.reserved) {
		// Insert-only reserve refused to clobber queued/running/terminal.
		return createWorkflowCreateResultFromRow(
			mapWorkflowProjectionToInspection(reservation.projection, input.userId),
		)
	}

	const releaseCreatingReservation = legacy(
		'deleteWorkflowProjectionIfCreating',
		() =>
			deleteWorkflowProjectionIfCreating({
				env,
				userId: input.userId,
				id,
			}),
	)

	// APP_DB remains for entitlement plan lookup only (not workflow projection).
	yield* legacy('assertWithinEntitlement', () =>
		assertWithinEntitlement({
			db: input.env.APP_DB,
			userId: payload.userId,
			email: input.userEmail,
			resource: 'concurrent_workflows',
			getCurrent: () => Promise.resolve(reservation.countBeforeReservation),
		}),
	).pipe(
		Effect.catchCause((cause) =>
			releaseCreatingReservation.pipe(Effect.andThen(Effect.failCause(cause))),
		),
	)

	const created = yield* legacy('workflowBinding.create', () =>
		workflowBinding.create({
			id,
			params: payload,
			retention: {
				successRetention: '30 days',
				errorRetention: '30 days',
			},
		}),
	).pipe(
		Effect.map((instance) => ({ instance })),
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = squashCause(cause)
				if (isDuplicateWorkflowInstanceError(error)) {
					const concurrent = yield* getExistingWorkflowInstance(
						workflowBinding,
						id,
					)
					if (concurrent) {
						yield* projectWorkflowRun({
							env,
							userId: input.userId,
							id,
							payload,
							status: concurrent.status ?? null,
						})
						if (idempotencyKeyInput) {
							const projectedRun = yield* findWorkflowRunByIdempotencyKey({
								env,
								userId: input.userId,
								idempotencyKey: idempotencyKeyInput,
								bindingName: dynamicCallableWorkflowsBindingName,
							})
							if (projectedRun) {
								return {
									result: createWorkflowCreateResultFromRow(projectedRun),
								}
							}
						}
						return {
							result: createWorkflowCreateResult({
								summary: concurrent,
								payload,
							}),
						}
					}
				}
				yield* releaseCreatingReservation
				return yield* Effect.failCause(cause)
			}),
		),
	)
	if ('result' in created) return created.result
	const instance = created.instance
	yield* projectWorkflowRun({
		env,
		userId: input.userId,
		id,
		payload,
		status: 'queued',
		createdAt: reservation.projection.createdAt,
	})
	const summary = yield* readWorkflowInstanceSummary(instance)
	if (summary.status) {
		yield* projectWorkflowRun({
			env,
			userId: input.userId,
			id,
			payload,
			status: summary.status,
			createdAt: reservation.projection.createdAt,
		})
	}
	if (idempotencyKeyInput) {
		const projectedRun = yield* findWorkflowRunByIdempotencyKey({
			env,
			userId: input.userId,
			idempotencyKey: idempotencyKeyInput,
			bindingName: dynamicCallableWorkflowsBindingName,
		})
		if (projectedRun) return createWorkflowCreateResultFromRow(projectedRun)
	}
	return createWorkflowCreateResult({ summary, payload })
})

export type CancelWorkflowRunResult =
	| { outcome: 'not_found' }
	| { outcome: 'already_terminal'; run: WorkflowRunInspection }
	| { outcome: 'cancelled'; run: WorkflowRunInspection }

export const cancelWorkflowRunForUser = Effect.fn(
	'package-workflows.cancelWorkflowRunForUser',
)(function* (input: {
	env: Pick<Env, 'DYNAMIC_CALLABLE_WORKFLOWS' | 'RUN_LOG'>
	userId: OwnerId
	workflowRunId: string
}): Effect.fn.Return<CancelWorkflowRunResult, unknown> {
	const env = input.env as Env
	const workflowRunId = normalizeNonEmptyString(
		input.workflowRunId,
		'workflowRunId',
	)
	// USER-ISOLATION BOUNDARY: never touch the workflow binding before this
	// ownership check passes. RunLog is keyed by userId.
	const owned = yield* getWorkflowRunForUser({
		env,
		userId: input.userId,
		id: workflowRunId,
	})
	if (!owned) {
		return { outcome: 'not_found' }
	}
	const row = owned
	if (row.status !== null && terminalWorkflowStatuses.has(row.status)) {
		return { outcome: 'already_terminal', run: row }
	}
	const workflowBinding = resolveWorkflowEngineBinding(env, row.bindingName)
	const instance: WorkflowInstance | null = yield* legacy(
		'workflowBinding.get',
		() => workflowBinding.get(row.id),
	).pipe(
		Effect.catchCause((cause) =>
			isMissingWorkflowInstanceError(squashCause(cause))
				? Effect.succeed(null)
				: Effect.failCause(cause),
		),
	)
	if (instance) {
		// Terminate before projecting cancelled: if the run finishes first,
		// terminate throws instead of stamping cancelled over a finished run.
		const terminated = yield* legacy('instance.terminate', () =>
			instance.terminate(),
		).pipe(
			Effect.as(null),
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					// Per Cloudflare WorkflowInstance.terminate (worker-configuration.d.ts):
					// "Terminate the instance. If it is errored, terminated or complete, an
					// error will be thrown." — that contract makes catch-and-reread correct.
					const statusResult: { status?: string } | null = yield* legacy(
						'instance.status',
						() => instance.status(),
					).pipe(Effect.catchCause(() => Effect.failCause(cause)))
					const engineStatus =
						typeof statusResult?.status === 'string'
							? statusResult.status
							: null
					if (engineStatus && terminalWorkflowStatuses.has(engineStatus)) {
						const now = yield* nowIso
						const payload = payloadFromWorkflowInspection(row)
						yield* projectWorkflowRun({
							env,
							userId: input.userId,
							id: row.id,
							payload,
							status: engineStatus,
							now,
							completedAt: row.completedAt ?? now,
							createdAt: row.createdAt,
						})
						return {
							outcome: 'already_terminal' as const,
							run: {
								...row,
								status: engineStatus as WorkflowRunStatus,
								updatedAt: now,
								completedAt: row.completedAt ?? now,
							},
						}
					}
					return yield* Effect.failCause(cause)
				}),
			),
		)
		if (terminated) return terminated
	} else {
		// Missing engine instance: re-read before deciding. A concurrent create
		// may still own a `creating` reservation; reporting cancelled here would
		// let that create overtake with queued/running.
		const latestMissing = yield* legacy('getWorkflowProjection', () =>
			getWorkflowProjection({
				env,
				userId: input.userId,
				id: row.id,
			}),
		)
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
			return { outcome: 'already_terminal', run: latestMissingRun }
		}
		// Non-creating active/unknown with no engine instance (retention expiry):
		// nothing can fire, so projecting cancelled below is safe.
	}
	const now = yield* nowIso
	// Guard against stamping cancelled over a concurrent terminal projection
	// write (complete/errored/…) that landed while terminate still succeeded —
	// the engine can still report running when the workflow's own terminal step
	// write has already finished. Re-read decides the winner before/after the
	// cancelled upsert. An active straggler (`mark workflow running`) that lands
	// after a successful cancelled projection can still flip the row back; the
	// next listWorkflowRunsForUser refresh then projects engine `terminated`.
	const beforeCancel = yield* legacy('getWorkflowProjection', () =>
		getWorkflowProjection({
			env,
			userId: input.userId,
			id: row.id,
		}),
	)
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
		return { outcome: 'already_terminal', run: beforeCancelRun }
	}
	const payload = payloadFromWorkflowInspection(beforeCancelRun)
	yield* projectWorkflowRun({
		env,
		userId: input.userId,
		id: row.id,
		payload,
		status: 'cancelled',
		now,
		completedAt: beforeCancelRun.completedAt ?? now,
		createdAt: beforeCancelRun.createdAt,
	})
	const projected = yield* legacy('getWorkflowProjection', () =>
		getWorkflowProjection({
			env,
			userId: input.userId,
			id: row.id,
		}),
	)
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
		return { outcome: 'cancelled', run: projectedRun }
	}
	if (
		projectedRun.status !== null &&
		terminalWorkflowStatuses.has(projectedRun.status)
	) {
		return { outcome: 'already_terminal', run: projectedRun }
	}
	// An active straggler write (for example `mark workflow running`) landed
	// between the cancelled upsert and the re-read. The terminate already
	// succeeded (or the instance was missing), so the cancellation itself
	// worked; report the effective cancelled status to the caller while the
	// row self-heals to the engine's terminal status on the next
	// listWorkflowRunsForUser refresh.
	return {
		outcome: 'cancelled',
		run: { ...projectedRun, status: 'cancelled' },
	}
})

/**
 * Terminate every non-terminal workflow run the user owns (account deletion).
 * Each run goes through {@link cancelWorkflowRunForUser}, so a run that is
 * still `creating` throws and the caller retries instead of leaving an engine
 * instance running after the account's storage is purged.
 */
export const cancelActiveWorkflowRunsForUser = Effect.fn(
	'package-workflows.cancelActiveWorkflowRunsForUser',
)(function* (input: {
	env: Pick<Env, 'DYNAMIC_CALLABLE_WORKFLOWS' | 'RUN_LOG'>
	userId: OwnerId
}): Effect.fn.Return<number, unknown> {
	const env = input.env as Env
	let cancelled = 0
	for (const status of workflowProjectionReservationStatuses) {
		let cursor: string | null = null
		do {
			const page = yield* legacy('listWorkflowProjections', () =>
				listWorkflowProjections({
					env,
					userId: input.userId,
					status,
					cursor,
					limit: runRecordMaxPageSize,
				}),
			)
			for (const projection of page.projections) {
				const result = yield* cancelWorkflowRunForUser({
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
})

export type ListWorkflowRunsForUserFilter = {
	/** Exact workflow run id (dynwf-… or pkgwf-…). */
	workflowId?: string | null
	status?: string | null
	packageId?: string | null
	/** Inclusive ISO lower bound on created_at. */
	since?: string | null
}

export const listWorkflowRunsForUser = Effect.fn(
	'package-workflows.listWorkflowRunsForUser',
)(function* (input: {
	env: Pick<Env, 'DYNAMIC_CALLABLE_WORKFLOWS' | 'RUN_LOG'>
	userId: OwnerId
	limit?: number
	filter?: ListWorkflowRunsForUserFilter | null
}): Effect.fn.Return<Array<WorkflowRunInspection>, unknown> {
	return (yield* listWorkflowRunPageForUser(input)).workflows
})

export class InvalidWorkflowRunCursorError extends Error {
	constructor() {
		super('cursor is not a valid workflowRunList next_cursor value.')
		this.name = 'InvalidWorkflowRunCursorError'
	}
}

/** One newest-first page of workflow runs; pass `nextCursor` back for the next page. */
export const listWorkflowRunPageForUser = Effect.fn(
	'package-workflows.listWorkflowRunPageForUser',
)(function* (input: {
	env: Pick<Env, 'DYNAMIC_CALLABLE_WORKFLOWS' | 'RUN_LOG'>
	userId: OwnerId
	limit?: number
	cursor?: string | null
	filter?: ListWorkflowRunsForUserFilter | null
}): Effect.fn.Return<
	{
		workflows: Array<WorkflowRunInspection>
		nextCursor: string | null
	},
	unknown
> {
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
		const listed = yield* legacy('listWorkflowProjections', () =>
			listWorkflowProjections({
				...shared,
				limit,
				cursor,
			}),
		)
		const rows = listed.projections.map((projection) =>
			mapWorkflowProjectionToInspection(projection, input.userId),
		)
		yield* refreshListedWorkflowRunStatuses({
			env,
			userId: input.userId,
			rows,
			forceRefresh: false,
		})
		return { workflows: rows, nextCursor: listed.nextCursor }
	}

	// Exact SQL matches plus every active projection (page through; max plan
	// allows more concurrent workflows than one list page). Refresh actives,
	// then keep only the requested status so stale "running" rows that already
	// finished are not missed and older terminal rows are not dropped behind a
	// newest-page window of actives.
	const [exact, activeProjections] = yield* Effect.all(
		[
			legacy('listWorkflowProjections', () =>
				listWorkflowProjections({
					...shared,
					status: statusFilter,
					limit,
					cursor,
				}),
			),
			listAllActiveWorkflowProjections(shared),
		],
		{ concurrency: 'unbounded' },
	)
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
	yield* refreshListedWorkflowRunStatuses({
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
})

const listAllActiveWorkflowProjections = Effect.fnUntraced(function* (shared: {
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
		const page = yield* legacy('listWorkflowProjections', () =>
			listWorkflowProjections({
				...shared,
				statuses: activeWorkflowStatusValues,
				limit: runRecordMaxPageSize,
				cursor,
			}),
		)
		projections.push(...page.projections)
		cursor = page.nextCursor
	} while (cursor)
	return projections
})

const refreshListedWorkflowRunStatuses = Effect.fnUntraced(function* (input: {
	env: Env
	userId: OwnerId
	rows: Array<WorkflowRunInspection>
	forceRefresh: boolean
}) {
	const now = new Date(yield* Clock.currentTimeMillis)
	yield* Effect.forEach(
		input.rows,
		(row) =>
			Effect.gen(function* () {
				if (!row.status || !activeWorkflowStatuses.has(row.status)) return
				if (!input.forceRefresh) {
					const updatedAtMs = new Date(row.updatedAt).getTime()
					if (
						Number.isFinite(updatedAtMs) &&
						now.getTime() - updatedAtMs < workflowStatusRefreshTtlMs
					) {
						return
					}
				}
				const workflowBinding = resolveWorkflowEngineBinding(
					input.env,
					row.bindingName,
				)
				const instance = yield* legacy('workflowBinding.get', () =>
					workflowBinding.get(row.id),
				).pipe(
					Effect.catchCause((cause) =>
						isMissingWorkflowInstanceError(squashCause(cause))
							? Effect.succeed(null)
							: Effect.failCause(cause),
					),
				)
				if (!instance) return
				const summary = yield* readWorkflowInstanceSummary(instance)
				if (!summary.status || !knownWorkflowStatuses.has(summary.status))
					return
				if (summary.status === row.status) return
				row.status = summary.status as WorkflowRunStatus
				row.updatedAt = now.toISOString()
				if (terminalWorkflowStatuses.has(row.status) && !row.completedAt) {
					row.completedAt = row.updatedAt
				}
				const payload = payloadFromWorkflowInspection(row)
				yield* projectWorkflowRun({
					env: input.env,
					userId: input.userId,
					id: row.id,
					payload,
					status: row.status,
					now: row.updatedAt,
					completedAt: row.completedAt,
					createdAt: row.createdAt,
				})
			}),
		{ concurrency: 'unbounded', discard: true },
	)
})

const stepDo = (
	typedStep: DynamicCallableWorkflowStep,
	name: string,
	config: WorkflowStepDoConfig,
	run: (ctx?: WorkflowStepAttemptContext) => Effect.Effect<JsonValue, unknown>,
) =>
	legacy(`step.${name}`, () =>
		typedStep.do(name, config, (ctx) => runEdge(run(ctx))),
	)

export class DynamicCallableWorkflowBase extends WorkflowEntrypoint<
	Env,
	DynamicCallableWorkflowPayload
> {
	run(
		event: Readonly<WorkflowEvent<DynamicCallableWorkflowPayload>>,
		step: WorkflowStep,
	) {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const payload = validateDynamicCallableWorkflowPayload(event.payload)
				applyDynamicWorkflowSentryScope({
					payload,
					instanceId: event.instanceId,
				})
				const runAt = new Date(payload.runAt)
				if (runAt.getTime() > (yield* Clock.currentTimeMillis)) {
					yield* legacy('step.sleepUntil', () =>
						step.sleepUntil('wait until dynamic workflow runAt', runAt),
					)
				}
				const typedStep = step as unknown as DynamicCallableWorkflowStep
				// Captured inside a step so replays after interruption reuse the original
				// start time. The clock starts after the scheduled runAt sleep so a
				// workflow queued days ahead does not record days of "runtime".
				const startedAtMs = Number(
					yield* stepDo(
						typedStep,
						'capture usage start time',
						workflowStepDoConfig,
						() => Clock.currentTimeMillis,
					),
				)
				yield* stepDo(
					typedStep,
					'mark workflow running',
					workflowStepDoConfig,
					() =>
						updateWorkflowRunStatus({
							env: self.env,
							id: event.instanceId,
							payload,
							status: 'running',
						}).pipe(Effect.as({ ok: true })),
				)
				const execute: Effect.Effect<JsonValue, unknown> = Effect.gen(
					function* () {
						if (isPackageCheckWorkflow(payload)) {
							return (yield* self.runPackageCheck(
								payload,
								event.instanceId,
								typedStep,
							)) as unknown as JsonValue
						}
						if (isReconciledPushPublishWorkflow(payload)) {
							return yield* self.runReconciledPushPublish(payload, typedStep)
						}
						const runPayload = yield* self.withRoutedPublishBuild(
							payload,
							typedStep,
						)
						return yield* stepDo(
							typedStep,
							runPayload.sourceType === 'package'
								? 'invoke saved package workflow export'
								: 'execute inline workflow code',
							workflowStepDoConfig,
							(stepCtx) =>
								Effect.gen(function* () {
									// An earlier attempt killed before its finish write (CPU or
									// memory limit) left its run row `running`.
									if ((stepCtx?.attempt ?? 1) > 1) {
										yield* legacy('closeStoppedWorkflowAttemptRuns', () =>
											closeStoppedWorkflowAttemptRuns({
												env: self.env,
												userId: payload.userId,
												workflowId: event.instanceId,
												outcome: 'retried',
											}),
										)
									}
									const invoke =
										runPayload.sourceType === 'package'
											? self.invokePackageWorkflowExport(
													runPayload,
													event.instanceId,
													stepCtx,
												)
											: self.invokeInlineWorkflowCode(
													runPayload,
													event.instanceId,
													stepCtx,
												)
									return yield* invoke.pipe(
										Effect.catchCause((cause) => {
											const error = squashCause(cause)
											// Suspension stays in force across step retries, so fail the
											// step once instead of waiting out the retry backoff.
											return isAccountSuspendedError(error)
												? Effect.fail(
														ownerOutcomeWorkflowStepError(error.message, error),
													)
												: Effect.fail(error)
										}),
									)
								}),
						)
					},
				)
				const result = yield* execute.pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							const error = squashCause(cause)
							const completedAt = yield* nowIso
							yield* updateWorkflowRunStatus({
								env: self.env,
								id: event.instanceId,
								payload,
								status: 'errored',
								lastError: getErrorMessage(error),
								completedAt,
							})
							yield* legacy('closeStoppedWorkflowAttemptRuns', () =>
								closeStoppedWorkflowAttemptRuns({
									env: self.env,
									userId: payload.userId,
									workflowId: event.instanceId,
									outcome: 'failed',
									...(shouldSuggestOffloadingPublish(payload)
										? { failureHint: publishOutsideCloudAdvice() }
										: {}),
									waitUntil: (promise) => self.ctx.waitUntil(promise),
								}),
							)
							yield* self.recordWorkflowRunUsage({
								typedStep,
								payload,
								instanceId: event.instanceId,
								startedAtMs,
								outcome: 'error',
								error,
							})
							return yield* Effect.fail(error)
						}),
					),
				)
				// The catch above only wraps workflow execution: a failing terminal
				// status write must not relabel a successful run as an error.
				const completedAt = yield* nowIso
				yield* updateWorkflowRunStatus({
					env: self.env,
					id: event.instanceId,
					payload,
					status: 'complete',
					completedAt,
				})
				yield* legacy('closeStoppedWorkflowAttemptRuns', () =>
					closeStoppedWorkflowAttemptRuns({
						env: self.env,
						userId: payload.userId,
						workflowId: event.instanceId,
						outcome: 'succeeded',
					}),
				)
				yield* self.recordWorkflowRunUsage({
					typedStep,
					payload,
					instanceId: event.instanceId,
					startedAtMs,
					outcome: 'success',
				})
				return result
			}),
		)
	}

	/**
	 * A publish run picks where it builds here, in its own step, so the call
	 * that dispatched it returned without waiting on a context build. The step
	 * outlasts a context build, and is not retried: a second attempt would
	 * start a second build.
	 */
	private withRoutedPublishBuild(
		payload: DynamicCallableWorkflowPayload,
		typedStep: DynamicCallableWorkflowStep,
	): Effect.Effect<DynamicCallableWorkflowPayload, unknown> {
		const self = this
		return Effect.gen(function* () {
			if (payload.sourceType !== 'inline' || !isPublishWorkflow(payload)) {
				return payload
			}
			const { packageContext, enqueuedCommit, params } = payload
			const requestedContext =
				typeof params?.['context'] === 'string' ? params['context'] : null
			if (
				params?.['publish_build_id'] ||
				requestedContext === 'cloud' ||
				!payload.lineage.actor ||
				!packageContext?.sourceId ||
				!enqueuedCommit
			) {
				return payload
			}
			const sourceId = packageContext.sourceId
			const buildId = yield* stepDo(
				typedStep,
				'route publish build',
				publishRouteStepDoConfig,
				() =>
					Effect.gen(function* () {
						const { routeDurablePublishBuild } = yield* legacy(
							'import',
							() => import('#worker/publish-offload/durable-publish-route.ts'),
						)
						return yield* Effect.gen(function* () {
							const user = yield* legacy('resolveBackgroundMcpUser', () =>
								resolveBackgroundMcpUser(self.env.APP_DB, payload.userId),
							)
							const source = yield* workflowRequestSource(
								self.env.APP_DB,
								payload,
							)
							return yield* legacy('routeDurablePublishBuild', () =>
								routeDurablePublishBuild({
									env: self.env,
									callerContext: createMcpCallerContext({
										baseUrl: getAppBaseUrl({ env: self.env }),
										executionOrigin: 'background',
										user,
										source,
									}),
									ownerUserId: payload.userId,
									packageId: packageContext.packageId,
									packageName: packageContext.kodyId,
									sourceId,
									commit: enqueuedCommit,
									requestedContext,
								}),
							)
						}).pipe(
							Effect.catchCause((cause) => {
								const error = squashCause(cause)
								return Effect.fail(
									isAccountSuspendedError(error)
										? ownerOutcomeWorkflowStepError(error.message, error)
										: terminalWorkflowStepError(getErrorMessage(error), error),
								)
							}),
						)
					}),
			)
			if (typeof buildId !== 'string') return payload
			return { ...payload, params: { ...params, publish_build_id: buildId } }
		})
	}

	/**
	 * The publish runs once: a retry would repeat a publish that already
	 * failed its checks or ran out of time. A run that dies backs its HEAD off
	 * so the reconcile job does not start it again on the next tick.
	 */
	private runReconciledPushPublish(
		payload: Extract<DynamicCallableWorkflowPayload, { sourceType: 'inline' }>,
		typedStep: DynamicCallableWorkflowStep,
	): Effect.Effect<JsonValue, unknown> {
		const self = this
		return Effect.gen(function* () {
			const {
				backOffReconciledPush,
				publishReconciledPush,
				readReconciledPushPublishParams,
				reconciledPushRefusalReason,
			} = yield* legacy(
				'import',
				() => import('#worker/jobs/reconciled-push-publish.ts'),
			)
			const params = readReconciledPushPublishParams(payload.params)
			const result = (yield* stepDo(
				typedStep,
				'publish pushed head',
				reconciledPushPublishStepDoConfig,
				() =>
					legacy('publishReconciledPush', () =>
						publishReconciledPush({
							env: self.env,
							userId: payload.userId,
							params,
						}),
					),
			).pipe(
				Effect.catchCause((cause) =>
					stepDo(typedStep, 'back off pushed head', workflowStepDoConfig, () =>
						legacy('backOffReconciledPush', () =>
							backOffReconciledPush({
								env: self.env,
								userId: payload.userId,
								params,
							}),
						).pipe(Effect.as({ ok: true })),
					).pipe(Effect.andThen(Effect.failCause(cause))),
				),
			)) as Awaited<ReturnType<typeof publishReconciledPush>>
			// A run that did not publish fails, so its idempotency key is released
			// and the same HEAD can be dispatched again after its retry window.
			const refusal = reconciledPushRefusalReason(result)
			if (refusal) return yield* Effect.fail(terminalWorkflowStepError(refusal))
			return result
		})
	}

	/** A built-in `packageCheck` run: each phase is its own durable step. */
	private runPackageCheck(
		payload: Extract<DynamicCallableWorkflowPayload, { sourceType: 'inline' }>,
		instanceId: string,
		typedStep: DynamicCallableWorkflowStep,
	) {
		const self = this
		return Effect.gen(function* () {
			const { runPackageCheckWorkflow, readPackageCheckRunParams } =
				yield* legacy('import', () => import('./package-check-run.ts'))
			const user = yield* legacy('resolveBackgroundMcpUser', () =>
				resolveBackgroundMcpUser(self.env.APP_DB, payload.userId),
			)
			const source = yield* workflowRequestSource(self.env.APP_DB, payload)
			const callerContext = createMcpCallerContext({
				baseUrl: getAppBaseUrl({ env: self.env }),
				executionOrigin: 'background',
				user,
				storageContext: null,
				source,
			})
			return yield* runPackageCheckWorkflow({
				env: self.env,
				userId: payload.userId,
				workflowId: instanceId,
				params: readPackageCheckRunParams(payload.params),
				request: callerContext.request ?? null,
				step: (name, run) =>
					typedStep.do(name, workflowStepDoConfig, () =>
						run().then((value) => value as JsonValue),
					) as never,
				reportProgress: (progress) =>
					setWorkflowProjectionProgress({
						env: self.env,
						userId: payload.userId,
						id: instanceId,
						progress,
					}).then(() => undefined),
			})
		})
	}

	private recordWorkflowRunUsage(input: {
		typedStep: DynamicCallableWorkflowStep
		payload: DynamicCallableWorkflowPayload
		instanceId: string
		startedAtMs: number
		outcome: 'success' | 'error'
		error?: unknown
	}) {
		const self = this
		return Effect.gen(function* () {
			if (!input.payload.userId) return
			// Emitted inside a step so a replayed run() returns the cached result
			// instead of recording the event again. The outcome is part of the step
			// name so cached results from one path can never shadow the other.
			const errorName =
				input.outcome === 'error' ? usageErrorNameFromUnknown(input.error) : ''
			yield* stepDo(
				input.typedStep,
				`record workflow usage (${input.outcome})`,
				workflowStepDoConfig,
				() =>
					Effect.gen(function* () {
						const nowMs = yield* Clock.currentTimeMillis
						yield* legacy('recordUsage', () =>
							recordUsage(self.env, {
								userId: input.payload.userId,
								eventType: 'workflow_run',
								entityId: input.instanceId,
								durationMs: nowMs - input.startedAtMs,
								outcome: input.outcome,
								...(errorName ? { errorName } : {}),
								actorUserId: '',
								automationSource: 'schedule',
							}),
						)
						return { ok: true }
					}),
			)
		})
	}

	/**
	 * A publish clears the source's reconcile horizon, so a newer push that is
	 * not followed by its own publish would wait for the daily backstop. Reopen
	 * the horizon so the next reconcile tick publishes the newest HEAD.
	 */
	private markPublishSourcePendingReconcile(input: {
		userId: OwnerId
		sourceId: string | null | undefined
	}) {
		const self = this
		return Effect.gen(function* () {
			const { userId, sourceId } = input
			if (!sourceId) return
			const tokenExpiresAt = yield* nowIso
			yield* legacy('markEntitySourcePendingExternalReconcile', () =>
				markEntitySourcePendingExternalReconcile(self.env.APP_DB, {
					id: sourceId,
					userId,
					tokenExpiresAt,
				}),
			).pipe(
				Effect.asVoid,
				Effect.catchCause((cause) =>
					Effect.sync(() => {
						console.warn(
							'durable publish reconcile mark failed; newest HEAD may wait for the daily reconcile backstop',
							{
								sourceId,
								error: getErrorMessage(squashCause(cause)),
							},
						)
					}),
				),
			)
		})
	}

	private markRetryableWorkflowRunIgnored(input: {
		userId: OwnerId
		runId: string | undefined
		willRetry: boolean
	}) {
		const self = this
		return Effect.gen(function* () {
			if (!input.willRetry || !input.runId) return
			const runId = input.runId
			yield* legacy('updateRunErrorTriage', () =>
				updateRunErrorTriage({
					env: self.env,
					userId: input.userId,
					runId,
					errorTriage: 'ignored',
					triageNote: workflowStepWillRetryTriageNote,
				}),
			).pipe(
				Effect.asVoid,
				Effect.catchCause((cause) =>
					Effect.sync(() => {
						console.warn('workflow-run-retry-triage-failed', squashCause(cause))
					}),
				),
			)
		})
	}

	private invokePackageWorkflowExport(
		payload: Extract<DynamicCallableWorkflowPayload, { sourceType: 'package' }>,
		instanceId: string,
		stepCtx?: WorkflowStepAttemptContext,
	): Effect.Effect<JsonValue, unknown> {
		const self = this
		return Effect.gen(function* () {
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
				env: self.env,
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
					self.ctx.waitUntil(promise)
				},
			})
			let logs: Array<string> | undefined
			const attempt = Effect.gen(function* () {
				const request = yield* workflowRequestSource(self.env.APP_DB, payload)
				// Ephemeral + raised timeout: Workflow step.do already caches
				// successful results. Keyed invoke would replay a sandbox timeout
				// on retry (~ms) instead of re-executing. The background budget
				// replaces the 90s interactive export cap.
				const response = yield* legacy('invokePackageExport', () =>
					invokePackageExport({
						env: self.env,
						baseUrl: getAppBaseUrl({
							env: self.env,
						}),
						token: {
							tokenId: packageWorkflowTokenId,
							userId: payload.userId,
							packageId: payload.packageId,
							exportNames: [payload.exportName],
							request,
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
						...(payload.execution
							? {
									executionTarget: {
										kind: 'workflow' as const,
										exportName: payload.exportName,
										execution: payload.execution,
									},
									parentRunHandle: runHandle,
								}
							: {}),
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
					}),
				)
				logs = readWorkflowInvocationLogs(response.body)
				const errorCode = readWorkflowInvocationErrorCode(response)
				if (errorCode === accountSuspendedErrorCode) {
					return yield* Effect.fail(new AccountSuspendedError())
				}
				if (errorCode === sourceRevisionChangedErrorCode) {
					// A retry would hit the same moved revision; fail the step once.
					return yield* Effect.fail(
						ownerOutcomeWorkflowStepError(
							getWorkflowInvocationErrorMessage(response),
						),
					)
				}
				if (response.status < 200 || response.status >= 300) {
					return yield* Effect.fail(workflowInvocationFailure(response))
				}
				const result = {
					status: response.status,
					body: toJsonSafeValue(response.body),
				}
				yield* legacy('finishRunRecord', () =>
					finishRunRecord({
						env: self.env,
						handle: runHandle,
						status: 'success',
						logs,
						result: response.body['result'],
					}),
				)
				return result
			})
			return yield* attempt.pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						const error = squashCause(cause)
						// Suspension becomes NonRetryableError in the step wrapper — leave
						// that run open, like a moved pinned revision. Other failures still
						// retry up to the step limit.
						const willRetry = attemptWillRetry(error, stepCtx)
						yield* legacy('finishRunRecord', () =>
							finishRunRecord({
								env: self.env,
								handle: runHandle,
								status: 'error',
								logs,
								error,
								// Only the attempt that ends the workflow notifies subscribers.
								skipErrorSubscriptions: willRetry,
							}),
						)
						yield* self.markRetryableWorkflowRunIgnored({
							userId: payload.userId,
							runId: runHandle?.id,
							willRetry,
						})
						return yield* Effect.fail(error)
					}),
				),
			)
		})
	}

	private invokeInlineWorkflowCode(
		payload: Extract<DynamicCallableWorkflowPayload, { sourceType: 'inline' }>,
		instanceId: string,
		stepCtx?: WorkflowStepAttemptContext,
	): Effect.Effect<JsonValue, unknown> {
		const self = this
		return Effect.gen(function* () {
			const packageContext = payload.packageContext
			if (packageContext === undefined) {
				return yield* Effect.fail(
					new Error(
						'Inline workflow payload is missing required package security context.',
					),
				)
			}
			// This stays lazy because run-kody-registry imports package-workflows to
			// expose workflow helpers to executed modules.
			const { runModuleWithRegistry } = yield* legacy(
				'import',
				() => import('#mcp/run-kody-registry.ts'),
			)
			const waitUntil = (promise: Promise<unknown>) => {
				self.ctx.waitUntil(promise)
			}
			const user = yield* legacy('resolveBackgroundMcpUser', () =>
				resolveBackgroundMcpUser(self.env.APP_DB, payload.userId),
			)
			const storageContext = packageContext
				? {
						sessionId: null,
						appId: packageContext.packageId,
						packageId: packageContext.packageId,
						storageId: null,
					}
				: null
			const source = yield* workflowRequestSource(self.env.APP_DB, payload)
			const callerContext = createMcpCallerContext({
				baseUrl: getAppBaseUrl({
					env: self.env,
				}),
				executionOrigin: 'background',
				user,
				storageContext,
				source,
			})
			const runHandle = beginRunRecord({
				env: self.env,
				userId: payload.userId,
				request: callerContext.request,
				context: {
					surface: 'workflow',
					name: payload.workflowName,
					// A failed run must name its package and commit on its own: the
					// workflow projection that also holds them is pruned separately.
					...(packageContext
						? {
								packageId: packageContext.packageId,
								kodyId: packageContext.kodyId,
								sourceId: packageContext.sourceId ?? null,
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
			const attempt = Effect.gen(function* () {
				const result = yield* legacy('runModuleWithRegistry', () =>
					runModuleWithRegistry(
						self.env,
						callerContext,
						payload.code,
						durablePublish && payload.enqueuedCommit
							? { ...payload.params, expected_head: payload.enqueuedCommit }
							: payload.params,
						{
							packageContext,
							executorTimeoutMs: backgroundExecutorTimeoutMs,
							runSurface: 'workflow',
							// A durable publish reports its phases on the run, where
							// packageRunResult shows them to whoever is polling.
							...(durablePublish
								? {
										reportProgress: (update: McpProgressUpdate) => {
											const message = update.message
											if (!message) return Promise.resolve()
											return setWorkflowProjectionProgress({
												env: self.env,
												userId: payload.userId,
												id: instanceId,
												progress: { phase: 'publish', message },
											}).then(() => undefined)
										},
									}
								: {}),
						},
					),
				)
				logs = result.logs
				if (result.error) {
					const message = getErrorMessage(result.error)
					const terminalIndex = message.indexOf(
						terminalInlineWorkflowErrorPrefix,
					)
					if (isTransientDurableObjectResetError(result.error)) {
						return yield* Effect.fail(new Error(message))
					}
					if (terminalIndex !== -1) {
						return yield* Effect.fail(
							ownerOutcomeWorkflowStepError(
								message.slice(
									terminalIndex + terminalInlineWorkflowErrorPrefix.length,
								),
							),
						)
					}
					// This is Kody's own publish wrapper, not user-authored code.
					if (durablePublish) {
						return yield* Effect.fail(
							new Error(message, { cause: result.error }),
						)
					}
					return yield* Effect.fail(new UserCodeError(message))
				}
				let value = toJsonSafeValue(result.result) as JsonValue
				if (durablePublish) {
					// The full answer, refusals included, is read with
					// packageRunResult: the compact result below drops the manifest,
					// dependents, and hints, and a refusal fails the run.
					yield* r2('package_workflows.run_result_put', () =>
						self.env.REPO_SESSION_BLOBS.put(
							packageRunResultKey(payload.userId, instanceId),
							JSON.stringify({
								kind: 'packagePublishExternalPush',
								result: value,
							}),
							{ httpMetadata: { contentType: 'application/json' } },
						),
					)
					const refusal = durablePublishRefusalReason(value)
					if (refusal) {
						return yield* Effect.fail(
							durablePublishFailedOnPlatform(value)
								? terminalWorkflowStepError(refusal)
								: ownerOutcomeWorkflowStepError(refusal),
						)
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
				yield* legacy('finishRunRecord', () =>
					finishRunRecord({
						env: self.env,
						handle: runHandle,
						status: 'success',
						logs,
						result: value,
					}),
				)
				return value
			})
			return yield* attempt.pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						let error = squashCause(cause)
						if (durablePublish && !isAccountSuspendedError(error)) {
							const state = yield* legacy('describeDurablePublishState', () =>
								describeDurablePublishState({
									env: self.env,
									userId: payload.userId,
									sourceId: packageContext?.sourceId,
									commit: payload.enqueuedCommit,
								}),
							)
							const errorMessage = getErrorMessage(error)
							const resetMessage =
								getDurableObjectIsolateResourceLimitResetMessage(error)
							const reason =
								resetMessage && !errorMessage.includes(resetMessage)
									? `${errorMessage} Caused by: ${resetMessage}`
									: errorMessage
							const message = `Publish workflow: ${state} ${reason}`
							if (isPublishConcurrencyCallerMessage(errorMessage)) {
								// A newer push or publish won the race. Retrying the pinned
								// commit cannot succeed, so fail now as a caller error (off
								// Sentry, KODY-DZ) and let reconcile publish the newest HEAD.
								yield* self.markPublishSourcePendingReconcile({
									userId: payload.userId,
									sourceId: packageContext?.sourceId,
								})
								error = ownerOutcomeWorkflowStepError(message, error)
							} else if (
								isNonRetryableError(error) &&
								isMcpCallerError(error)
							) {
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
						const willRetry = attemptWillRetry(error, stepCtx)
						yield* legacy('finishRunRecord', () =>
							finishRunRecord({
								env: self.env,
								handle: runHandle,
								status: 'error',
								logs,
								// The owner's alert for a publish that ran out of time or compute
								// names the build-outside-cloud path.
								error:
									!willRetry && isPublishComputeFailure(payload, error)
										? new Error(
												`${getErrorMessage(error)} ${publishOutsideCloudAdvice()}`,
											)
										: error,
								skipErrorSubscriptions: willRetry,
							}),
						)
						yield* self.markRetryableWorkflowRunIgnored({
							userId: payload.userId,
							runId: runHandle?.id,
							willRetry,
						})
						return yield* Effect.fail(error)
					}),
				),
			)
		})
	}
}

export const DynamicCallableWorkflow = Sentry.instrumentWorkflowWithSentry(
	(env: Env) => buildSentryOptions(env),
	DynamicCallableWorkflowBase,
)
