import {
	annotateExecuteFailure,
	withIncidentNote,
} from '@kody-internal/shared/active-incidents.ts'
import type { ExecuteRequestTrace } from '#worker/usage/execute-request-trace.ts'
import {
	type PreparedExecuteTaskModule,
	runModuleWithRegistry,
} from '#mcp/run-kody-registry.ts'
import {
	backgroundExecutorTimeoutMs,
	mcpTaskWorkflowTimeoutSeconds,
} from '#mcp/executor-budgets.ts'
import { callerOrgSessionAnalyticsEnabled } from '#worker/session-analytics/consent.ts'
import {
	importedPackageNames,
	observeSessionToolCall,
} from '#worker/session-analytics/record.ts'
import { walletGuardActorUserId } from '#worker/wallet-guard/enforce.ts'
import {
	attachGuestResultBlock,
	guestResultOutputSchemaFields,
} from '#worker/guest/guest-result-block.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { looksLikePackageCanary } from '@kody-internal/shared/package-execution-canary.ts'
import { ExecutionContextError } from '#worker/execution-contexts/errors.ts'
import { planLimitAgentHeadsUpEnabled } from '#worker/notifications/plan-limit-heads-up.ts'
import {
	computeIncludeHeadsUpClaimTtlSeconds,
	computeIncludeHeadsUpKvKey,
	formatComputeIncludeHeadsUp,
} from '#mcp/compute-include-heads-up.ts'
import { orgResourcePath, orgUsagePath } from '#universal/org-pages.ts'
import {
	type ExecuteRoutingArgs,
	executeRoutingInputFields,
	routeExecuteForCaller,
} from '#worker/execution-contexts/execute-routing.ts'
import { describeUserExecutionChain } from '#worker/execution-contexts/service.ts'
import {
	describeRanOn,
	describeRanOnWithWorkerUnits,
	ranOnFromMetadata,
	type ExecuteRanOn,
	type ExecutionContextRunMetadata,
} from '#worker/execution-contexts/routing.ts'
import * as Sentry from '@sentry/cloudflare'
import type {
	CallToolResult,
	ContentBlock,
	ToolAnnotations,
} from '@modelcontextprotocol/sdk/types.js'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { z } from 'zod'
import {
	mcpCallWorkspaceOutput,
	mcpWorkspaceField,
	resolveMcpCallWorkspace,
} from '#mcp/call-workspace.ts'
import { ApiError } from '#worker/open-api/errors.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	callerFeatureFlagEvaluationError,
	callerFeatureFlagEvaluationFailure,
	resolveCallerFeatureFlags,
} from '#mcp/capabilities/access-control.ts'
import { runWithRequestPermissions } from '#worker/authorization/authorize.ts'
import { buildExecuteAttributionMetadata } from '#worker/run-records/execute-attribution.ts'
import { executeToolDescription } from '#mcp/instructions/execute-tool-description.ts'
import { limitExecutionContextRunResult } from '@kody-internal/shared/execution-result-limit.ts'
import {
	defaultExecutionResponseLimitBytes,
	formatLimitedExecutionOutput,
	limitExecutionResultValue,
	formatExecutionOutput,
	getExecutionErrorDetails,
	createExecutorSandboxTimeoutMessage,
	type ClaimWorkerDay,
} from '#mcp/executor.ts'
import { entitlementStructuredContent } from '#mcp/entitlement-metadata.ts'
import { getCapabilityRegistryForContext } from '#mcp/capabilities/registry.ts'
import { getInboundRequestSignal } from '#mcp/inbound-request-signal.ts'
import {
	credentialCallMapSchema,
	normalizeCredentialCallMap,
	type CredentialCallMapInput,
} from '#worker/credentials/credential-call-map.ts'
import type { McpRegistrationAgent } from '#mcp/mcp-registration-agent.ts'
import { createProgressReporter, type McpToolCallExtra } from '#mcp/progress.ts'
import {
	callerContextFields,
	errorFields,
	logMcpEvent,
} from '#mcp/observability.ts'
import {
	conversationIdInputField,
	type memoryContextInputField,
	memoryContextInputFieldFor,
	resolveConversationId,
} from './tool-call-context.ts'
import {
	buildMemoryRetrievalQuery,
	buildMemoryStructuredContent,
	formatSurfacedMemoriesMarkdown,
	surfaceToolMemories,
} from './memory-tool-context.ts'
import { finishToolTiming, startToolTiming } from './tool-timing.ts'
import { prependToolMetadataContent } from './tool-response-content.ts'
import { buildKodyToolIcons } from './tool-icons.ts'
import {
	applyRawFetchHostCounts,
	codeUsesIntegrationAuthHelpers,
	createRawFetchHostSink,
	type RawFetchHostNudgeState,
} from '#mcp/raw-fetch-host-nudge.ts'
import {
	applyPreferLocalExecuteNudge,
	dailyFreshWorkersFromClaim,
	isKnownWebOnlyMcpClient,
	monthlyIncludeForPreferLocalNudge,
	preferLocalNudgeMonthKey,
	shouldTipPreferLocalExecuteNudge,
} from '#mcp/prefer-local-execute-nudge.ts'
import { isPreRunUsageDenial } from '#worker/entitlements/errors.ts'
import {
	readMonthlyComputeUsage,
	type MonthlyComputeUsage,
} from '#worker/billing/compute-overage-usage.ts'
import {
	getCachedUserEntitlement,
	readExecuteUniqueWorkerUsage,
} from '#worker/entitlements/service.ts'
import {
	admitHostedExecuteCall,
	buildExecuteUsageReport,
	claimedUsageForNow,
	type ClaimedExecuteUsage,
	createExecuteWorkerDayClaim,
	executeAdmissionStructuredContent,
	executeLoopDetectedErrorCode,
	executeRateLimitedErrorCode,
	executeRepeatKey,
} from '#mcp/execute-admission.ts'
import {
	createDefaultExecuteIdempotencyKey,
	createDetachableAbortSignal,
	remainingTransportBudgetMs,
	watchExecuteTransport,
} from '#mcp/execute-transport-budget.ts'
import {
	abandonRunRecord,
	beginRunRecord,
	claimRunRecord,
	ensureRunRecordStarted,
	updateRunningRunRecordMetadata,
	finishRunRecord,
	getRunRecord,
	getRunRecordByIdempotencyKey,
} from '#worker/run-records/service.ts'
import {
	runRecordMaxIdempotencyKeyLength,
	type RunRecord,
	type RunRecordHandle,
} from '#worker/run-records/types.ts'
import {
	scheduleFleetExecuteLastPlatformFailure,
	scheduleFleetExecuteLastSuccess,
	syntheticMcpExecuteHealthCode,
} from '#worker/execute-health-heartbeat.ts'
import { recordApiRequestProgress } from '#worker/open-api/request-progress.ts'
import { executeRunProgressStep } from '@kody-internal/shared/api-request-progress.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	classifyExecuteFailure,
	executeFailureSchema,
	readExecuteFailure,
	recordExecuteFailure,
	type ExecuteStartEvidence,
} from '#mcp/execute-failure.ts'
import { kodyAppShellToolMeta } from '#mcp/app-shell/register.ts'
import {
	resolveKodyAppPayload,
	splitKodyAppMarker,
	withoutKodyAppMarker,
} from '#mcp/app-shell/app-result.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const executeTool = {
	name: 'execute',
	title: 'Execute code',
	description: executeToolDescription,
	annotations: {
		readOnlyHint: false,
		// Execute can delete, overwrite, send, revoke, or otherwise make
		// irreversible changes depending on the module and capabilities called.
		destructiveHint: true,
		idempotentHint: false,
		openWorldHint: true,
	} satisfies ToolAnnotations,
} as const

/**
 * Advertised MCP output schema for the execute tool's `structuredContent`
 * envelope. This record is the single source of truth for tools/list JSON
 * Schema and {@link ExecuteToolStructuredContent}. Keep every top-level key
 * responses emit here — strict clients (Claude Code, MCP SDK Ajv) reject
 * undeclared fields with `additionalProperties: false`. Compound values stay
 * `z.unknown()` so server-side Zod validation never rejects a real response;
 * the module return value stays `unknown` by construction.
 */
export const executeToolOutputSchema = {
	conversationId: z
		.string()
		.optional()
		.describe(
			'Tool conversation id; pass it back on subsequent search/execute calls.',
		),
	timing: z
		.unknown()
		.optional()
		.describe(
			'Server-side timing: startedAt, endedAt, durationMs, optional serverTiming phases.',
		),
	runId: z
		.string()
		.optional()
		.describe(
			'Run record id. When the call is still running at the transport budget, poll runGet with this id.',
		),
	idempotencyKey: z
		.string()
		.optional()
		.describe(
			'Caller-supplied or server-assigned idempotency key. Present on a transport-budget follow response. Retry execute with this key to read the same run.',
		),
	inProgress: z
		.boolean()
		.optional()
		.describe(
			'True when a keyed retry found the original run still executing.',
		),
	status: z
		.string()
		.optional()
		.describe('Run status accompanying inProgress lookups.'),
	replayed: z
		.boolean()
		.optional()
		.describe('True when a keyed retry returned a retained earlier result.'),
	returnedBytes: z
		.number()
		.optional()
		.describe('Serialized size of the returned value.'),
	truncated: z
		.boolean()
		.optional()
		.describe('True when the result was truncated to fit responseLimit.'),
	note: z.string().optional().describe('Truncation note when truncated.'),
	result: z
		.unknown()
		.optional()
		.describe("The module default export's return value (arbitrary JSON)."),
	kodyApp: z
		.unknown()
		.optional()
		.describe(
			'App view for hosts that render MCP Apps: data, buttons, and actions for the Kody app shell. Present when the module returned __kodyApp.',
		),
	error: z
		.string()
		.optional()
		.describe('Error summary when execution failed (isError is set).'),
	errorName: z.string().optional().describe('Error name for replayed errors.'),
	executionFailure: executeFailureSchema.optional(),
	errorDetails: z
		.unknown()
		.optional()
		.describe('Structured details for sandbox errors.'),
	errorCode: z
		.string()
		.optional()
		.describe(
			'Machine-readable code for a coded sandbox error or execution-context routing error.',
		),
	attempts: z
		.array(z.unknown())
		.optional()
		.describe(
			'Execution-context routing attempts when no execution context was available.',
		),
	entitlement: z
		.unknown()
		.optional()
		.describe(
			'Focused plan-limit or quota fields when a call is denied. Omitted from ordinary successes.',
		),
	notices: z
		.array(z.unknown())
		.optional()
		.describe(
			'Execution-context notices that are new or changed since you last saw them: `context-elevation` (the machine this ran on can do more than you can personally) `context-misconfigured`, and `context-open-shell` (a machine you operate gives your runs an unrestricted shell with no package list). Each has contextId, contextName, fingerprint, summary, href, dismissible, and entries or codes where they apply.',
		),
	usage: z
		.unknown()
		.optional()
		.describe(
			'Hosted execute allowance after this call: unit, and per window (day, plus week when the plan has one) used, limit, remaining, resetsAt. Repeats of code already run today do not count.',
		),
	rateLimit: z
		.unknown()
		.optional()
		.describe(
			'Set when a safety ceiling (denial-of-wallet guard) refused the call before it ran: the limit key, scope (user or org), window, limit, retryAfterSeconds, and the support address.',
		),
	admission: z
		.object({
			code: z.enum([executeRateLimitedErrorCode, executeLoopDetectedErrorCode]),
			retryAfterMs: z.number(),
		})
		.optional()
		.describe(
			'Set when a runaway or loop brake refused the call before it ran: the refusal code and how long to wait before the same call is admitted.',
		),
	logs: z
		.array(z.unknown())
		.optional()
		.describe('Console output captured from the sandboxed module.'),
	warnings: z
		.array(z.string())
		.optional()
		.describe(
			'Server guidance, e.g. raw-fetch host nudges, or the once-a-month usage heads-up when this workspace has used 80% or more of its included unique worker-days.',
		),
	memories: z
		.unknown()
		.optional()
		.describe('Relevant stored memories surfaced for this call.'),
	ranOn: z
		.unknown()
		.optional()
		.describe(
			'Where the run happened, on every routed response (input errors before routing may omit it): { kind: "cloud" | "context", id: "cloud" | context id, name: "Kody cloud" | context name, yours?, timing?, attempts, fellBackToCloud, workerUnits? }. workerUnits is the unique worker-days charged by the worker of this call: 0 on an execution context or when that worker already ran today, 1 when Kody cloud started it today; omitted while a cloud run is still in progress. attempts lists contexts that passed on it (offline, busy, skipped, or lost: it dropped before it started the run, so the run moved to the next target) with reasons. timing (ms, context runs that reported it): queueMs, setupMs (packageGraphMs, packageGraphCached), executeMs, hopCount, hopMs (hopP50Ms, hopMaxMs, hopNewConnections, hopConnectMs, and Kody per-hop medians hopServerP50Ms, hopWireP50Ms, hopLeaseP50Ms, hopLeaseSessionP50Ms, hopAccessP50Ms, hopAccountP50Ms, hopDispatchP50Ms), and daemonMs on the machine, serverMs on Kody, transitMs = serverMs - daemonMs for dispatch plus return.',
		),
	executionContext: z
		.unknown()
		.optional()
		.describe(
			'Legacy detail for runs that involved an execution context (same attempts and fellBackToCloud as ranOn). Prefer ranOn.',
		),
	...guestResultOutputSchemaFields,
}

/** Longest a detached context run waits for its main run record to start. */
const runRecordStartWaitMs = 2_000

const executeCodeRequiredMessage =
	'execute requires `code`: a single ESM module string with a default export.'

function executeCodeMissingError(issue: { input: unknown }) {
	return issue.input === undefined ? executeCodeRequiredMessage : undefined
}

const executeCodeFieldDescription =
	'Single ESM module string with imports/exports and a default export to execute. Imports may be arbitrary npm packages compatible with the Cloudflare Workers runtime; prefer packages over rewriting helpers.'

export async function registerExecuteTool(agent: McpRegistrationAgent) {
	const icons = buildKodyToolIcons(agent.getCallerContext().baseUrl)
	const sessionAnalyticsEnabled = await callerOrgSessionAnalyticsEnabled(
		agent.getEnv(),
		agent.getCallerContext(),
	)
	agent.server.registerTool(
		executeTool.name,
		{
			title: executeTool.title,
			description: executeTool.description,
			outputSchema: { ...executeToolOutputSchema, org: mcpWorkspaceField },
			// Predeclares the one app shell every Kody app renders through.
			_meta: kodyAppShellToolMeta,
			...(icons ? { icons } : {}),
			inputSchema: z.object({
				org: mcpWorkspaceField,
				code: z
					.string({ error: executeCodeMissingError })
					.describe(executeCodeFieldDescription),
				params: z
					.record(z.string(), z.unknown())
					.optional()
					.describe(
						'JSON object passed as the first argument to the default export. Put varying capability args here so the same `code` graph is reused.',
					),
				responseLimit: z
					.number()
					.int()
					.min(1)
					.optional()
					.describe(
						"Soft cap on the default export's JSON/text result. Oversized results are truncated. Project large API payloads before returning. Protocol __mcpContent media uses a separate limit and fails explicitly when oversized; oversized text-only protocol content is truncated.",
					),
				conversationId: conversationIdInputField,
				memoryContext: memoryContextInputFieldFor(sessionAnalyticsEnabled),
				idempotencyKey: z
					.string()
					.min(1)
					.max(runRecordMaxIdempotencyKeyLength)
					.optional()
					.describe(
						'Optional idempotency key. Omit it for ordinary calls. If the call is still running at the transport budget, Kody assigns one and returns it with runId. Reuse that key to read the in-progress or retained run instead of starting the mutation again.',
					),
				credentials: credentialCallMapSchema.optional(),
				...executeRoutingInputFields,
			}),
			annotations: executeTool.annotations,
		},
		async (args: ExecuteToolCallArgs & { org?: string }, toolExtra) => {
			let callerContext
			try {
				callerContext = await resolveMcpCallWorkspace(
					agent.getEnv(),
					agent.getCallerContext(),
					args.org,
					true,
					args.code,
				)
			} catch (error) {
				if (
					error instanceof Error &&
					agent.getEnv().SENTRY_ENVIRONMENT === 'production'
				) {
					error.message = await withIncidentNote(error.message)
				}
				if (!(error instanceof ApiError)) throw error
				return {
					isError: true,
					content: [{ type: 'text' as const, text: error.message }],
					structuredContent: {
						error: error.message,
						errorCode: error.code,
						errorDetails: error.toBody().error.details,
					},
				}
			}
			const result = await runExecuteToolCall({
				env: agent.getEnv(),
				callerContext,
				loopbackExports: agent.getLoopbackExports(),
				waitUntil: agent.waitUntil?.bind(agent),
				mcpAgent: agent,
				detachedWorkLimitMs: agent.detachedWorkLimitMs,
				args,
				extra: toolExtra,
			})
			return {
				...result,
				structuredContent: {
					...result.structuredContent,
					...mcpCallWorkspaceOutput(callerContext),
				},
			}
		},
	)
}

export type ExecuteToolCallArgs = {
	code?: string
	params?: Record<string, unknown>
	responseLimit?: number
	conversationId?: string
	memoryContext?: z.infer<typeof memoryContextInputField>
	idempotencyKey?: string
	credentials?: CredentialCallMapInput
} & ExecuteRoutingArgs

export async function runExecuteToolCall(
	input: Parameters<typeof runExecuteToolCallUnobserved>[0],
) {
	input.executeTrace?.preflight(input.args.code?.length ?? 0)
	const result = await observeSessionToolCall({
		env: input.env,
		callerContext: input.callerContext,
		tool: 'execute',
		conversationId: input.args.conversationId,
		memoryContext: input.args.memoryContext,
		waitUntil: input.waitUntil,
		packageNames:
			typeof input.args.code === 'string'
				? importedPackageNames(input.args.code)
				: [],
		run: () => runExecuteToolCallUnobserved(input),
	})
	const content = result.structuredContent as
		| Record<string, unknown>
		| undefined
	const source = fleetEvidenceSource(input)
	if (source && result.isError && !content?.['replayed']) {
		await trackExecutePlatformFailure(
			input,
			source,
			readExecuteFailure(content),
		)
	}
	if (result.isError && input.env.SENTRY_ENVIRONMENT === 'production') {
		await annotateExecuteFailure(result)
	}
	return result
}

export type FleetEvidenceSource = 'live' | 'synthetic' | 'unverified-canary'

async function trackExecutePlatformFailure(
	input: Pick<
		Parameters<typeof runExecuteToolCallUnobserved>[0],
		'env' | 'waitUntil'
	>,
	source: FleetEvidenceSource | undefined,
	failure: ReturnType<typeof classifyExecuteFailure>,
) {
	if (!source || !failure?.kind) return
	await scheduleFleetExecuteLastPlatformFailure({
		kind: failure.kind,
		synthetic: source === 'synthetic',
		waitUntil: input.waitUntil,
		kv: input.env.BUNDLE_ARTIFACTS_KV,
	})
}

function fleetEvidenceSource(input: {
	mcpAgent?: McpRegistrationAgent
	fleetEvidenceSource?: FleetEvidenceSource
	args: ExecuteToolCallArgs
}) {
	if (!input.mcpAgent) return input.fleetEvidenceSource
	if (input.args.code === syntheticMcpExecuteHealthCode) return 'synthetic'
	return looksLikePackageCanary(input.args.code ?? '', input.args.params)
		? 'unverified-canary'
		: 'live'
}

async function runExecuteToolCallUnobserved(input: {
	executeTrace?: ExecuteRequestTrace
	env: Env
	callerContext: ReturnType<McpRegistrationAgent['getCallerContext']>
	loopbackExports: Cloudflare.Exports
	waitUntil?: (promise: Promise<unknown>) => void
	mcpAgent?: McpRegistrationAgent
	fleetEvidenceSource?: FleetEvidenceSource
	args: ExecuteToolCallArgs
	extra?: McpToolCallExtra
	/** Cheap display label for started_by (API token name). Never a secret. */
	startedByLabel?: string | null
	/** How long to wait before returning a follow handle. Default 45s. */
	transportBudgetMs?: number
	/**
	 * Set on lanes where only `waitUntil` keeps work alive after the response:
	 * a run still going this long after the follow response is stopped with a
	 * recorded timeout instead of being cut off with no outcome.
	 */
	detachedWorkLimitMs?: number
	taskDispatch?: {
		prepared: PreparedExecuteTaskModule
		workerDayCreated: boolean
		runRecord: RunRecordHandle
	}
}) {
	const {
		code,
		params,
		responseLimit,
		conversationId,
		memoryContext,
		idempotencyKey,
		credentials,
	} = input.args
	const timingStart = startToolTiming()
	const env = input.env
	// Hand terminal run-record writes and nested-invocation
	// observability to the caller's waitUntil so they stop
	// serializing the execute response they observe.
	const waitUntil = input.waitUntil
	const evidenceSource = fleetEvidenceSource(input)
	const reportProgress = createProgressReporter(input.extra)
	const callerContext = input.callerContext
	const resolvedConversationId = resolveConversationId(conversationId)
	const {
		baseUrl,
		hasUser,
		userId,
		storageId: boundStorageId,
	} = callerContextFields(callerContext)
	const activeStorageId = boundStorageId ?? null
	const mcpCallerFields = {
		baseUrl,
		hasUser,
		userId,
		conversationId: resolvedConversationId,
		hasMemoryContext: memoryContext != null,
		...(activeStorageId ? { storageId: activeStorageId } : {}),
	}
	const taskDispatch = input.taskDispatch
	const normalizedIdempotencyKey =
		normalizeExecuteIdempotencyKey(idempotencyKey)
	// A lookup miss does not rule out a concurrent claim for the same key.
	const startEvidence: ExecuteStartEvidence = {
		started: normalizedIdempotencyKey && !taskDispatch ? null : false,
	}
	let claimedRunHandle: RunRecordHandle | null = taskDispatch?.runRecord ?? null
	let runRowOwned = Boolean(taskDispatch?.runRecord.context.idempotencyKey)
	let transportDetached = false
	let detachTransportAfterResponse = false
	let transportSignal: ReturnType<typeof createDetachableAbortSignal> | null =
		null
	let claimedExecuteUsage: ClaimedExecuteUsage | null = null
	let contextRunUsage: ReturnType<typeof readExecuteUsage> | null = null
	let chargedWorkerUnits = Number(taskDispatch?.workerDayCreated ?? false)
	let detachedWork: Promise<unknown> | null = null
	const transportBudgetMs = input.transportBudgetMs
	const response = await attachGuestResultBlock(
		await attachExecuteUsage(
			attachWorkerUnits(await runExecuteToolWithErrorBoundary()),
		),
		{ env, callerContext },
	)
	// Detach only after the follow response is built, including the
	// usage read. A caller cancel before that still stops the sandbox.
	// Nested-function assignments are invisible to TS control-flow
	// analysis on the outer lets, so reassert the declared type.
	const signalAfterResponse = transportSignal as ReturnType<
		typeof createDetachableAbortSignal
	> | null
	if (detachTransportAfterResponse && signalAfterResponse) {
		if (!signalAfterResponse.signal.aborted) {
			signalAfterResponse.detach()
		}
		transportDetached = true
		scheduleDetachedWorkDeadline(signalAfterResponse)
	}
	return response

	/**
	 * Stop a detached run before the host drops it, so the timeout lands on
	 * the run record instead of an unknown `platform_interrupted` outcome.
	 */
	function scheduleDetachedWorkDeadline(
		detachable: ReturnType<typeof createDetachableAbortSignal>,
	) {
		const limitMs = input.detachedWorkLimitMs
		const work = detachedWork as Promise<unknown> | null
		if (limitMs === undefined || !work || detachable.signal.aborted) return
		const timer = setTimeout(() => {
			const elapsedMs = performance.now() - timingStart.startedAtMs
			const error = new Error(
				createExecutorSandboxTimeoutMessage(
					Math.max(1, Math.round(elapsedMs / 1000)) * 1000,
				),
			)
			error.name = 'TimeoutError'
			detachable.abort(error)
		}, limitMs)
		// oxlint-disable-next-line kody-custom/no-floating-promise -- The detached work is awaited by its owner; this settlement observer only clears the deadline timer.
		void work.finally(() => clearTimeout(timer))
	}

	/**
	 * Units this call's own worker charged, on `ranOn` and its text line.
	 * Context runs never claim one; a cloud run still in progress has not
	 * settled yet, so it is left out until runGet.
	 */
	function attachWorkerUnits<
		Response extends {
			content: Array<ContentBlock>
			structuredContent: Record<string, unknown>
		},
	>(response: Response): Response {
		const ranOn = response.structuredContent['ranOn'] as
			| ExecuteRanOn
			| undefined
		if (!ranOn || typeof ranOn !== 'object' || !('kind' in ranOn)) {
			return response
		}
		if (
			ranOn.kind === 'cloud' &&
			response.structuredContent['inProgress'] === true
		) {
			return response
		}
		const workerUnits = ranOn.kind === 'context' ? 0 : chargedWorkerUnits
		const lines = new Set([
			describeRanOn(ranOn),
			describeRanOn(ranOn, { running: true }),
		])
		return {
			...response,
			content: response.content.map((block) =>
				block.type === 'text' && lines.has(block.text)
					? {
							...block,
							text: describeRanOnWithWorkerUnits(block.text, workerUnits),
						}
					: block,
			),
			structuredContent: {
				...response.structuredContent,
				ranOn: { ...ranOn, workerUnits },
			},
		}
	}

	/** The caller's hosted allowance, or null when it is unknown. Never throws. */
	async function readExecuteUsage() {
		const ownerId = callerContext.request?.org.id ?? null
		if (!callerContext.user?.userId || !ownerId) return null
		const now = new Date()
		const usage =
			claimedUsageForNow(claimedExecuteUsage, now) ??
			(await readExecuteUniqueWorkerUsage({
				db: env.APP_DB,
				env,
				userId: ownerId,
				email: entitlementEmailForOwner(callerContext, ownerId),
				now,
			}).catch((error: unknown) => {
				console.warn('execute-usage-read-failed', error)
				return null
			}))
		return usage ? buildExecuteUsageReport(usage, now) : null
	}

	async function attachExecuteUsage<
		Response extends { structuredContent: Record<string, unknown> },
	>(response: Response): Promise<Response> {
		const usage = await (contextRunUsage ?? readExecuteUsage())
		if (!usage) return response
		return {
			...response,
			structuredContent: { ...response.structuredContent, usage },
		}
	}

	async function runExecuteToolWithErrorBoundary() {
		try {
			return await runExecuteTool()
		} catch (cause) {
			// Setup failures (registry build, module bundling, executor
			// creation) must return a structured MCP error instead of an
			// unhandled rejection, mirroring the search tool boundary.
			// Finalize any pre-claimed keyed run so retries can replay the
			// error instead of seeing a stuck `running` row.
			// Nested-function assignments are invisible to TS control-flow
			// analysis on the outer `let`, so reassert the declared type.
			const claimedHandle = claimedRunHandle as RunRecordHandle | null
			const retainedFailure = readExecuteFailure(
				claimedHandle?.context.metadata,
			)
			const executionFailure =
				retainedFailure ??
				classifyExecuteFailure(
					startEvidence.started,
					cause,
					startEvidence.preparingArtifact,
				)
			if (
				executionFailure?.safe_to_retry &&
				!retainedFailure &&
				claimedHandle &&
				!taskDispatch
			) {
				recordExecuteFailure(claimedHandle, executionFailure)
				await finishRunRecord({
					env,
					onPersisted: input.executeTrace?.recorded,
					handle: claimedHandle,
					status: 'error',
					error: cause,
				})
			}
			// Setup refusals without retained guidance release the key. A
			// transport-budget detach already handed the caller this run,
			// so abandoning it would delete the handle they are polling.
			if (
				claimedHandle &&
				!transportDetached &&
				!taskDispatch &&
				!executionFailure?.safe_to_retry
			) {
				await abandonRunRecord({ env, handle: claimedHandle })
			}
			if (claimedHandle && taskDispatch) {
				await trackExecutePlatformFailure(
					input,
					evidenceSource,
					executionFailure,
				)
				recordExecuteFailure(claimedHandle, executionFailure)
				await finishRunRecord({
					env,
					handle: claimedHandle,
					status: 'error',
					error: cause,
					onlyIfRunning: true,
				})
				throw cause
			}
			const timing = finishToolTiming(timingStart)
			const error = cause instanceof Error ? cause : new Error(String(cause))
			const { errorName, errorMessage } = errorFields(error)
			const errorDetails = getExecutionErrorDetails(error, {
				orgSlug: callerContext.request?.org.slug,
				adHocExecute: true,
			})
			logMcpEvent({
				category: 'mcp',
				tool: 'execute',
				toolName: 'execute',
				outcome: 'failure',
				durationMs: timing.durationMs,
				...mcpCallerFields,
				sandboxError: false,
				errorName,
				errorMessage,
				cause: error,
			})
			return {
				content: prependToolMetadataContent(resolvedConversationId, [
					{ type: 'text', text: `Error: ${error.message}` },
					...executeFailureContent(executionFailure),
				]),
				structuredContent: {
					conversationId: resolvedConversationId,
					timing,
					error: error.message,
					...(executionFailure && { executionFailure }),
					...(claimedHandle &&
						executionFailure?.safe_to_retry && { runId: claimedHandle.id }),
					...(errorDetails ? { errorDetails } : {}),
					...entitlementStructuredContent(cause),
					...executeAdmissionStructuredContent(error),
					...(error instanceof ExecutionContextError
						? { errorCode: error.code, ...error.details }
						: {}),
				},
				isError: true,
			}
		}
	}

	async function runExecuteTool() {
		// Look up an existing keyed execute run before admission so
		// transport-timeout retries can replay / report in-progress
		// without spending the runaway brake or loading a worker.
		const storageOwnerId = callerContext.request?.org.id ?? null
		const entitlementEmail = storageOwnerId
			? entitlementEmailForOwner(callerContext, storageOwnerId)
			: null
		if (!taskDispatch && normalizedIdempotencyKey && storageOwnerId) {
			const existing = await getRunRecordByIdempotencyKey({
				env,
				userId: storageOwnerId,
				idempotencyKey: normalizedIdempotencyKey,
				surface: 'execute',
			})
			if (existing) {
				input.executeTrace?.run('existing')
				const timing = finishToolTiming(timingStart)
				return buildKeyedExecuteLookupResponse({
					run: existing,
					orgSlug: callerContext.request?.org.slug,
					conversationId: resolvedConversationId,
					timing,
				})
			}
		}

		// Re-read caller flags per call so a kill-switch applies on the
		// next call even when the tool was registered earlier. Plan lookup overlaps
		// that read. An evaluation failure must not consume quota.
		const liveFlagsPromise = resolveCallerFeatureFlags(env, callerContext)
		const entitlementPrefetch =
			callerContext.user?.userId && storageOwnerId
				? getCachedUserEntitlement(env.APP_DB, {
						userId: storageOwnerId,
						email: entitlementEmail,
					}).then(
						() => undefined,
						// Warm-up only: the entitlement reads after admission surface their own error.
						() => {},
					)
				: null
		await liveFlagsPromise
		const flagFailure = await callerFeatureFlagEvaluationFailure(
			env,
			callerContext,
		)
		if (flagFailure) {
			throw callerFeatureFlagEvaluationError(flagFailure.cause)
		}
		void entitlementPrefetch
		// Registry assembly starts before quota to overlap the quota check.
		// It is awaited only after quota and a fresh idempotency claim, so a
		// denied call does not run bundled package code.
		input.executeTrace?.phase('registry_start')
		const registryPromise = getCapabilityRegistryForContext({
			env,
			callerContext,
		})
		// Marks the early start handled; registryPromise is awaited after quota.
		void registryPromise.catch(() => {})
		if (!code?.trim()) {
			throw new McpCallerError(executeCodeRequiredMessage)
		}
		const moduleCode = code
		const executeRunMetadata = {
			conversationId: resolvedConversationId,
			...buildExecuteAttributionMetadata(),
		}

		// Runaway and loop brakes before claim/bundling/sandbox so a refused call
		// costs nothing and does not poison a key. The plan cap counts
		// unique workers and is spent inside the executor, once the
		// worker id is known and before that worker loads.
		const claimWorkerDay =
			!taskDispatch && callerContext.user?.userId && storageOwnerId
				? createExecuteWorkerDayClaim({
						env,
						ownerId: storageOwnerId,
						email: entitlementEmail,
						onUsage: (claimed) => {
							claimedExecuteUsage = claimed
							if (claimed.usage.created) chargedWorkerUnits += 1
						},
						waitUntil,
						orgBudget: callerContext.request
							? {
									orgId: callerContext.request.org.id,
									orgSlug: callerContext.request.org.slug,
									actorUserId: callerContext.request.actor?.userId ?? null,
									actorUsername: callerContext.request.actor?.username ?? null,
								}
							: undefined,
					})
				: undefined
		// Admission is a UserMeter round trip that only gates work below it,
		// so let it overlap the registry read; nothing that writes, retrieves
		// memories, or runs sandbox code proceeds until it has admitted.
		const normalizedCallMap = normalizeCredentialCallMap(credentials)
		// Runs on an execution context never count toward hosted quota, so
		// when routing is possible admission waits until routing picks cloud.
		const deferAdmission =
			Boolean(claimWorkerDay) && Boolean(callerContext.request?.actor)
		const startAdmission = async () => {
			if (!claimWorkerDay || !storageOwnerId) return null
			input.executeTrace?.phase('admission')
			return admitHostedExecuteCall({
				env,
				ownerId: storageOwnerId,
				email: entitlementEmail,
				actorUserId: walletGuardActorUserId(callerContext.request),
				repeatKey: await executeRepeatKey({
					credential: callerContext.request?.credential ?? null,
					actorUserId:
						callerContext.request?.actor?.userId ??
						callerContext.user?.userId ??
						null,
					conversationId,
					code: moduleCode,
					params,
					credentials: normalizedCallMap,
				}),
			})
		}
		let admissionPromise = deferAdmission ? null : startAdmission()
		// Marks the early start handled; admissionPromise is awaited before the run.
		void admissionPromise?.catch(() => {})

		if (storageOwnerId) {
			// Claim or begin before sandbox work so a transport-budget
			// follow response already has a run id. Caller-supplied keys
			// stay on the awaited claim path. Omitted keys get a
			// server-assigned key without failing the call when RUN_LOG
			// cannot record one.
			await admissionPromise
		}
		input.executeTrace?.phase('run_record')
		const executeStartedByLabel = input.startedByLabel?.trim() || null
		if (taskDispatch) {
			// The workflow owns the run claimed by tools/call.
		} else if (normalizedIdempotencyKey && storageOwnerId) {
			const claim = await claimRunRecord({
				env,
				userId: storageOwnerId,
				request: callerContext.request,
				startedByLabel: executeStartedByLabel,
				context: {
					surface: 'execute',
					name: null,
					storageId: activeStorageId,
					idempotencyKey: normalizedIdempotencyKey,
					metadata: executeRunMetadata,
				},
			})
			if (!claim) {
				throw new Error(
					'Unable to claim execute idempotency key; RUN_LOG is unavailable.',
				)
			}
			if (!claim.claimed) {
				input.executeTrace?.run('existing')
				const timing = finishToolTiming(timingStart)
				return buildKeyedExecuteLookupResponse({
					run: claim.run,
					orgSlug: callerContext.request?.org.slug,
					conversationId: resolvedConversationId,
					timing,
				})
			}
			claimedRunHandle = claim.handle
			runRowOwned = true
			startEvidence.started = false
		} else if (storageOwnerId) {
			const generatedKey = createDefaultExecuteIdempotencyKey()
			claimedRunHandle = beginRunRecord({
				env,
				userId: storageOwnerId,
				waitUntil,
				request: callerContext.request,
				startedByLabel: executeStartedByLabel,
				context: {
					surface: 'execute',
					name: null,
					storageId: activeStorageId,
					idempotencyKey: generatedKey,
					metadata: executeRunMetadata,
				},
			})
		}
		if (claimedRunHandle) {
			input.executeTrace?.run(runRowOwned ? 'claimed' : 'handle')
			// Over the Open API, if this isolate dies while the run goes on
			// (a run on an execution context keeps going), the edge's 503 can
			// still name the run. A generated key is not named: its running
			// row may not be written yet, so a retry with it could run twice.
			const recorded = recordApiRequestProgress({
				step: executeRunProgressStep,
				runId: claimedRunHandle.id,
				idempotencyKey: runRowOwned ? normalizedIdempotencyKey : null,
			})
			if (waitUntil) waitUntil(recorded)
			else void recorded
		}

		// Registry assembly and memory retrieval can run package code.
		// The transport deadline covers that setup plus the sandbox, so a
		// slow prelude still returns a follow handle before the client
		// drops the tools/call.
		let surfacedMemories: Awaited<
			ReturnType<typeof surfaceToolMemories>
		> | null = null
		let registeredCapabilityCount = 0
		const rawFetchHosts = createRawFetchHostSink()
		const credentialCallMapWarnings: Array<string> = []
		transportSignal = createDetachableAbortSignal(getInboundRequestSignal())
		const activeTransportSignal = transportSignal
		let transportBudgetFollow = false
		const followingRun = () => transportDetached || transportBudgetFollow
		const detachedExecutionFailure = (cause: unknown) =>
			readExecuteFailure(claimedRunHandle?.context.metadata) ??
			classifyExecuteFailure(
				startEvidence.started,
				cause,
				startEvidence.preparingArtifact,
			)
		const trackDetachedPlatformFailure = (cause: unknown) =>
			trackExecutePlatformFailure(
				input,
				evidenceSource,
				detachedExecutionFailure(cause),
			)
		const recordDetachedExecuteFailure = async (cause: unknown) => {
			await trackDetachedPlatformFailure(cause)
			if (!claimedRunHandle) return
			try {
				const current = await withDeadline(
					{
						label: 'run_log.get_run',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						getRunRecord({
							env,
							userId: claimedRunHandle!.userId,
							runId: claimedRunHandle!.id,
						}),
				).catch((readError: unknown) => {
					reportHandledError(
						'record-detached-execute-failure-run-read',
						readError,
					)
					return null
				})
				if (current && current.run.status !== 'running') return
				recordExecuteFailure(claimedRunHandle, detachedExecutionFailure(cause))
				// The caller already left with this run id. Persist the
				// failure for runGet even if the running row is not
				// readable yet. finish upserts the terminal row.
				await finishRunRecord({
					env,
					onPersisted: input.executeTrace?.recorded,
					handle: claimedRunHandle,
					status: 'error',
					error: cause,
				})
			} catch (error) {
				console.warn('execute-transport-budget-finish-failed', error)
			}
		}
		const readTransportBudgetFollow = async (handle: RunRecordHandle) => {
			let started = false
			let current: { run: RunRecord } | null = null
			try {
				started = await ensureRunRecordStarted({ env, handle })
				current = await withDeadline(
					{
						label: 'run_log.get_run',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						getRunRecord({
							env,
							userId: handle.userId,
							runId: handle.id,
						}),
				)
			} catch (error) {
				console.warn('execute-transport-budget-read-failed', error)
			}
			if (current && current.run.status !== 'running') {
				return {
					transportFollow: 'terminal' as const,
					run: current.run,
				}
			}
			// A caller-supplied claim already owns the key. A generated
			// key is advertised only after the running row is readable,
			// so a retry cannot claim the same key and start a second
			// sandbox.
			const keyOwned = runRowOwned || started || Boolean(current)
			const idempotencyKey = keyOwned
				? (handle.context.idempotencyKey?.trim() ?? '')
				: ''
			await reportProgress?.({
				progress: 1,
				message: idempotencyKey
					? `Still running (runId: ${handle.id}). Poll runGet. idempotencyKey: ${idempotencyKey}.`
					: `Still running (runId: ${handle.id}). Poll runGet. Do not start another mutation.`,
			})
			return {
				transportFollow: 'running' as const,
				runId: handle.id,
				idempotencyKey,
			}
		}
		const mayDispatchToContext =
			!taskDispatch && callerContext.request?.actor && claimedRunHandle
		if (mayDispatchToContext) startEvidence.started = null
		input.executeTrace?.phase('route')
		const routed = taskDispatch
			? null
			: await routeExecuteForCaller({
					env,
					callerContext,
					args: input.args,
					runRecord: claimedRunHandle,
					code: moduleCode,
					params,
					conversationId: resolvedConversationId,
					...(responseLimit !== undefined ? { responseLimit } : {}),
					credentials: normalizedCallMap,
					waitMs: remainingTransportBudgetMs({
						startedAtMs: timingStart.startedAtMs,
						budgetMs: transportBudgetMs,
					}),
					signal: activeTransportSignal.signal,
				})
		if (mayDispatchToContext && (!routed || routed.kind === 'cloud')) {
			startEvidence.started = false
		}
		if (routed?.kind === 'cloud' && routed.metadata) {
			Object.assign(executeRunMetadata, {
				executionContext: routed.metadata,
			})
			if (claimedRunHandle) {
				claimedRunHandle.context.metadata = {
					...claimedRunHandle.context.metadata,
					executionContext: routed.metadata,
				}
				// Best-effort and never throws; routing must not wait on it. The
				// running-row check keeps a late write off a finished run.
				const metadataWrite = updateRunningRunRecordMetadata({
					env,
					handle: claimedRunHandle,
				})
				if (waitUntil) waitUntil(metadataWrite)
				else void metadataWrite
			}
		}
		const { ranOnContent, ranOnFields } = ranOnParts(
			routed?.kind === 'cloud' ? routed.metadata : null,
		)
		if (routed?.kind === 'pending' || routed?.kind === 'queued') {
			transportDetached = true
			// The context finishes this row later; make sure the running row
			// (idempotency key, started_by) is readable before the caller polls.
			const started = claimedRunHandle
				? await Promise.race([
						ensureRunRecordStarted({ env, handle: claimedRunHandle }).catch(
							(error: unknown) => {
								console.warn('execute-context-run-start-failed', error)
								return false
							},
						),
						new Promise<false>((resolve) =>
							setTimeout(resolve, runRecordStartWaitMs, false),
						),
					])
				: false
			const timing = finishToolTiming(timingStart)
			return buildTransportBudgetFollowResponse({
				conversationId: resolvedConversationId,
				timing,
				runId: routed.runId,
				idempotencyKey:
					runRowOwned || started
						? (claimedRunHandle?.context.idempotencyKey?.trim() ?? '')
						: '',
				memories: null,
				executionContext: routed.metadata,
			})
		}
		if (routed?.kind === 'ran') {
			input.executeTrace?.phase('format')
			transportDetached = true
			const timing = finishToolTiming(timingStart)
			const ranOnContext = ranOnParts(routed.metadata)
			// The run has ended, so its usage can be read beside the notices.
			contextRunUsage = readExecuteUsage()
			const notices = await executeContextNotices(
				env,
				callerContext,
				ranOnContext.ranOnFields.ranOn,
			)
			// Same app view as a hosted run: `__kodyApp` in the module's return
			// value becomes the app shell's payload. It is split before the
			// result is limited, so a large view does not truncate the result,
			// and never from a downstream MCP passthrough result.
			const contextRaw = routed.result.structuredContent as
				| Record<string, unknown>
				| undefined
			const { extractMcpPassthrough } =
				await import('#worker/mcp/downstream-mcp-result.ts')
			const contextAppSplit =
				routed.result.isError || extractMcpPassthrough(contextRaw?.result)
					? null
					: splitKodyAppMarker(contextRaw?.result)
			const boundedResult = limitExecutionContextRunResult(
				contextAppSplit
					? withoutKodyAppMarker(routed.result, contextAppSplit.rest)
					: routed.result,
				responseLimit ?? defaultExecutionResponseLimitBytes,
			)
			const contextApp = contextAppSplit
				? await resolveKodyAppPayload({
						env,
						callerContext,
						marker: contextAppSplit.marker,
					})
				: null
			return {
				content: prependToolMetadataContent(resolvedConversationId, [
					...(boundedResult.content as Array<ContentBlock>),
					...ranOnContext.ranOnContent,
				]),
				structuredContent: {
					...boundedResult.structuredContent,
					...(contextApp &&
						('payload' in contextApp
							? { kodyApp: contextApp.payload }
							: { warnings: [contextApp.error] })),
					conversationId: resolvedConversationId,
					timing,
					...(claimedRunHandle ? { runId: claimedRunHandle.id } : {}),
					...ranOnContext.ranOnFields,
					...(notices.length > 0 ? { notices } : {}),
				},
				isError: boundedResult.isError,
			}
		}
		if (deferAdmission) {
			admissionPromise = startAdmission()
			await admissionPromise
		}
		const startExecuteTask = input.mcpAgent?.startExecuteTask
		if (
			startExecuteTask &&
			!taskDispatch &&
			claimWorkerDay &&
			claimedRunHandle &&
			callerContext.request?.membership?.role &&
			(!routed || (routed.kind === 'cloud' && !routed.metadata))
		) {
			const prepared: {
				artifact?: PreparedExecuteTaskModule | null
				attribution?: Parameters<ClaimWorkerDay>[1]
			} = {}
			startEvidence.preparingArtifact = true
			const preparation = (async () => {
				const registry = await registryPromise
				return await runWithRequestPermissions(
					{ env, request: callerContext.request },
					() =>
						runModuleWithRegistry(env, callerContext, moduleCode, params, {
							executorExports: input.loopbackExports,
							capabilityRegistry: registry,
							credentialCallMap: normalizedCallMap
								? { map: normalizedCallMap, strict: false }
								: null,
							signal: activeTransportSignal.signal,
							startEvidence,
							taskModule: {
								prepare(artifact, attribution) {
									prepared.artifact = artifact
									prepared.attribution = attribution
								},
							},
						}),
				)
			})()
			const watched = watchExecuteTransport(
				preparation,
				remainingTransportBudgetMs({
					startedAtMs: timingStart.startedAtMs,
					budgetMs: transportBudgetMs,
				}),
			)
			const settled = await watched.raced
			if (settled.kind === 'budget') {
				const error = new Error(
					'The execute module could not be prepared before the response deadline.',
				)
				activeTransportSignal.abort(error)
				throw error
			}
			if (settled.kind === 'rejected') throw settled.error
			if (settled.value.error) throw new Error(settled.value.error)
			startEvidence.preparingArtifact = false
			if (prepared.artifact && prepared.attribution) {
				const staleAfter = new Date(
					Date.now() + (mcpTaskWorkflowTimeoutSeconds + 60) * 1000,
				).toISOString()
				if (
					!(await ensureRunRecordStarted({
						env,
						handle: claimedRunHandle,
						staleAfter,
					}))
				) {
					throw new Error('Unable to persist the execute run before dispatch.')
				}
				await startExecuteTask({
					invocation: {
						callerContext,
						fleetEvidenceSource: evidenceSource,
						args: { ...input.args, conversationId: resolvedConversationId },
						runRecord: claimedRunHandle,
					},
					ownerEmail: entitlementEmail,
					module: prepared.artifact,
					attribution: prepared.attribution,
					claimWorkerDay,
					signal: activeTransportSignal.signal,
					onWorkflowDispatch() {
						startEvidence.started = null
					},
				})
				return buildTransportBudgetFollowResponse({
					conversationId: resolvedConversationId,
					timing: finishToolTiming(timingStart),
					runId: claimedRunHandle.id,
					idempotencyKey: claimedRunHandle.context.idempotencyKey ?? '',
					memories: null,
					executionContext: null,
				})
			}
			if (prepared.artifact !== null)
				throw new Error('The execute module could not be prepared.')
		}
		const admittedWork = (async () => {
			input.executeTrace?.phase('registry')
			const [registry] = await Promise.all([registryPromise, admissionPromise])
			registeredCapabilityCount = Object.keys(
				registry.capabilityHandlers,
			).length
			input.executeTrace?.phase('memories')
			surfacedMemories = await surfaceToolMemories({
				env,
				callerContext,
				conversationId: resolvedConversationId,
				retrievalQuery: buildMemoryRetrievalQuery(memoryContext),
			})
			const credentialCallMap = normalizedCallMap
				? {
						map: normalizedCallMap,
						strict: false,
						onWarnings: (warnings: Array<string>) => {
							credentialCallMapWarnings.push(...warnings)
						},
					}
				: null
			return await Sentry.startSpan(
				{
					name: 'mcp.tool.execute',
					op: 'mcp.tool',
					attributes: {
						'mcp.tool': 'execute',
					},
				},
				async () => {
					try {
						const execution = runWithRequestPermissions(
							{ env, request: callerContext.request },
							async () =>
								runModuleWithRegistry(env, callerContext, moduleCode, params, {
									executorExports: input.loopbackExports,
									capabilityRegistry: registry,
									rawFetchHostSink: rawFetchHosts.sink,
									executeTrace: input.executeTrace,
									conversationId: resolvedConversationId,
									runRecordHandle: claimedRunHandle,
									claimWorkerDay,
									startEvidence,
									...(taskDispatch && {
										executorTimeoutMs: backgroundExecutorTimeoutMs,
										taskModule: taskDispatch,
									}),
									credentialCallMap,
									waitUntil,
									reportProgress: reportProgress ?? undefined,
									signal: activeTransportSignal.signal,
									runRecord: {
										surface: 'execute',
										name: null,
										storageId: activeStorageId,
										idempotencyKey:
											claimedRunHandle?.context.idempotencyKey ??
											normalizedIdempotencyKey,
										metadata: executeRunMetadata,
									},
								}),
						)
						const settled = execution.then(
							async (value) => {
								if (followingRun() && value.error) {
									await trackDetachedPlatformFailure(value.error)
								}
								if (
									evidenceSource === 'live' &&
									followingRun() &&
									!value.error
								) {
									const { extractMcpPassthrough } =
										await import('#mcp/downstream-mcp-result.ts')
									const passthrough = extractMcpPassthrough(value.result)
									if (!passthrough?.isError) {
										await scheduleFleetExecuteLastSuccess({
											waitUntil,
											kv: env.BUNDLE_ARTIFACTS_KV,
										})
									}
								}
								return value
							},
							async (cause: unknown) => {
								if (followingRun()) {
									await recordDetachedExecuteFailure(cause)
								}
								throw cause
							},
						)
						return await settled
					} catch (cause) {
						if (followingRun() && claimedRunHandle) {
							const idempotencyKey = runRowOwned
								? (claimedRunHandle.context.idempotencyKey?.trim() ?? '')
								: ''
							return {
								transportFollow: 'running' as const,
								runId: claimedRunHandle.id,
								idempotencyKey,
							}
						}
						// A usage denial happens before the worker loads: the
						// outer boundary releases the key, as for any other
						// pre-sandbox refusal.
						if (isPreRunUsageDenial(cause)) throw cause
						if (taskDispatch) throw cause
						// Bundling the caller-provided module (syntax errors,
						// unresolved imports) throws before the sandbox runs;
						// route it through the sandbox-error result path so it
						// is not logged as a platform failure. Finish a still-
						// running claimed row only — if the registry already
						// wrote a terminal row, do not double-finish.
						if (claimedRunHandle) {
							const current = await withDeadline(
								{
									label: 'run_log.get_run',
									timeoutMs: outboundTimeoutMs.durableObject,
								},
								() =>
									getRunRecord({
										env,
										userId: claimedRunHandle!.userId,
										runId: claimedRunHandle!.id,
									}),
							).catch((readError: unknown) => {
								reportHandledError('execute-bundle-failure-run-read', readError)
								return null
							})
							if (!current || current.run.status === 'running') {
								recordExecuteFailure(
									claimedRunHandle,
									classifyExecuteFailure(startEvidence.started, cause),
								)
								await finishRunRecord({
									env,
									onPersisted: input.executeTrace?.recorded,
									handle: claimedRunHandle,
									status: 'error',
									error: cause,
								})
							}
						}
						return {
							result: undefined,
							error: getErrorMessage(cause),
							logs: [],
							...(claimedRunHandle ? { runId: claimedRunHandle.id } : {}),
						}
					}
				},
			)
		})()
		const observedAdmittedWork = admittedWork.then(
			() => undefined,
			async (cause: unknown) => {
				// Registry or memory can fail after we commit to a follow
				// response and before the sandbox promise exists. Record
				// that on the run the caller is polling. `transportDetached`
				// flips only after the usage read, which is too late.
				if (!followingRun()) return
				await recordDetachedExecuteFailure(cause)
			},
		)
		waitUntil?.(observedAdmittedWork)
		detachedWork = observedAdmittedWork
		let spanned:
			| Awaited<typeof admittedWork>
			| Awaited<ReturnType<typeof readTransportBudgetFollow>>
		if (taskDispatch || !claimedRunHandle) {
			spanned = await admittedWork
		} else {
			const watched = watchExecuteTransport(
				admittedWork,
				remainingTransportBudgetMs({
					startedAtMs: timingStart.startedAtMs,
					budgetMs: transportBudgetMs,
				}),
			)
			const raced = await watched.raced
			if (raced.kind === 'budget') {
				await Promise.resolve()
				const peeked = watched.peek()
				if (peeked?.ok === true) {
					spanned = peeked.value
				} else if (peeked && peeked.ok === false) {
					throw peeked.error
				} else {
					// Stay attached while the run row is confirmed. A caller
					// cancel during that read must still stop the sandbox.
					// Detach only once the follow response is about to return,
					// so completing the HTTP response does not cancel the work.
					transportBudgetFollow = true
					const follow = await readTransportBudgetFollow(claimedRunHandle)
					// A caller cancel does not overwrite an in-flight success
					// with client_disconnected, and the response still carries
					// the run id. The abort signal stays attached, so a sandbox
					// that is still running stops through its own handler.
					if (follow.transportFollow === 'terminal') {
						activeTransportSignal.detach()
						transportDetached = true
					} else {
						detachTransportAfterResponse = true
					}
					spanned = follow
				}
			} else if (raced.kind === 'rejected') {
				throw raced.error
			} else {
				spanned = raced.value
			}
		}
		if (
			'transportFollow' in spanned &&
			spanned.transportFollow === 'terminal'
		) {
			const timing = finishToolTiming(timingStart)
			const outcome = spanned.run.status === 'error' ? 'failure' : 'success'
			logMcpEvent({
				category: 'mcp',
				tool: 'execute',
				toolName: 'execute',
				outcome,
				durationMs: timing.durationMs,
				...mcpCallerFields,
				registeredCapabilityCount,
				sandboxError: outcome === 'failure',
				context: { transportBudgetFollow: true, runId: spanned.run.id },
			})
			return buildKeyedExecuteLookupResponse({
				run: spanned.run,
				orgSlug: callerContext.request?.org.slug,
				conversationId: resolvedConversationId,
				timing,
			})
		}
		if ('transportFollow' in spanned && spanned.transportFollow === 'running') {
			const timing = finishToolTiming(timingStart)
			logMcpEvent({
				category: 'mcp',
				tool: 'execute',
				toolName: 'execute',
				outcome: 'success',
				durationMs: timing.durationMs,
				...mcpCallerFields,
				registeredCapabilityCount,
				sandboxError: false,
				context: {
					transportBudgetFollow: true,
					runId: spanned.runId,
				},
			})
			return buildTransportBudgetFollowResponse({
				conversationId: resolvedConversationId,
				timing,
				runId: spanned.runId,
				idempotencyKey: spanned.idempotencyKey,
				memories: surfacedMemories,
				executionContext: routed?.kind === 'cloud' ? routed.metadata : null,
				detachedWorkLimitMs: input.detachedWorkLimitMs,
			})
		}
		input.executeTrace?.phase('format')
		return await finalizeHostedResult(spanned)

		async function finalizeHostedResult(
			result: Exclude<
				Awaited<typeof admittedWork>,
				{ transportFollow: string }
			>,
		): Promise<
			CallToolResult & { structuredContent: Record<string, unknown> }
		> {
			const timing = {
				...finishToolTiming(timingStart),
				...(result.serverTiming && result.serverTiming.length > 0
					? { serverTiming: result.serverTiming }
					: {}),
			}
			const durationMs = timing.durationMs
			const cloudPinNotices: Array<string> = []
			if (
				input.args.context?.trim() === 'cloud' &&
				!input.args.requires?.length &&
				callerContext.request?.actor &&
				callerContext.request?.org.id
			) {
				const chainSummary = await describeUserExecutionChain(env.APP_DB, {
					orgId: callerContext.request.org.id,
					userId: callerContext.request.actor.userId,
				})
				if (chainSummary.cloudPinNotice) {
					cloudPinNotices.push(chainSummary.cloudPinNotice)
				}
			}
			// The notices below read the same rollup. Start it once, on first need.
			let monthlyUsage: Promise<MonthlyComputeUsage> | null = null
			const readMonthlyUsage: ReadMonthlyUsage = (ownerId, now) =>
				(monthlyUsage ??= readMonthlyComputeUsage({
					db: env.APP_DB,
					stableUserId: ownerId,
					month: preferLocalNudgeMonthKey(now),
				}))
			const rawFetchHostNudges = [
				...cloudPinNotices,
				...credentialCallMapWarnings,
				...(await resolveRawFetchHostNudges({
					agent: input.mcpAgent ?? agentlessNudgeState(),
					env,
					callerContext,
					conversationId: resolvedConversationId,
					hostCounts: rawFetchHosts.hostCounts(),
					usedIntegrationAuthHelpers:
						codeUsesIntegrationAuthHelpers(moduleCode),
				})),
				...(
					await Promise.all([
						resolvePreferLocalExecuteNudges({
							agent: input.mcpAgent ?? agentlessNudgeState(),
							env,
							callerContext,
							conversationId: resolvedConversationId,
							claimed: claimedExecuteUsage,
							readMonthlyUsage,
						}),
						resolveComputeIncludeHeadsUp({
							env,
							callerContext,
							claimed: claimedExecuteUsage,
							readMonthlyUsage,
						}),
					])
				).flat(),
			]
			const runId =
				typeof result.runId === 'string'
					? result.runId
					: (claimedRunHandle?.id ?? undefined)
			// A generated key is not durable until the running row is confirmed.
			// In-budget responses already carry the module result, so they
			// include only a caller-supplied key. The transport-budget
			// follow response adds a generated key after that confirmation.
			const idempotencyKeyForResponse = runRowOwned
				? claimedRunHandle?.context.idempotencyKey?.trim() ||
					normalizedIdempotencyKey ||
					undefined
				: undefined
			const follow = {
				...(runId ? { runId } : {}),
				...(idempotencyKeyForResponse
					? { idempotencyKey: idempotencyKeyForResponse }
					: {}),
			}

			if (result.error) {
				const executionFailure =
					readExecuteFailure(claimedRunHandle?.context.metadata) ??
					classifyExecuteFailure(startEvidence.started, result.error)
				const errorDetails = getExecutionErrorDetails(result.error, {
					orgSlug: callerContext.request?.org.slug,
					adHocExecute: true,
				})
				const { errorName, errorMessage } = errorFields(result.error)
				logMcpEvent({
					category: 'mcp',
					tool: 'execute',
					toolName: 'execute',
					outcome: 'failure',
					durationMs,
					...mcpCallerFields,
					registeredCapabilityCount,
					sandboxError: true,
					errorName,
					errorMessage,
					cause: result.error,
				})
				return {
					content: prependToolMetadataContent(resolvedConversationId, [
						{
							type: 'text',
							text: formatExecutionOutput(result),
						},
						...executeFailureContent(executionFailure),
						...ranOnContent,
						...formatRawFetchHostNudgeContent(rawFetchHostNudges),
						...formatSurfacedMemoriesMarkdown(surfacedMemories),
					]),
					structuredContent: {
						conversationId: resolvedConversationId,
						timing,
						...follow,
						returnedBytes: 0,
						error: errorMessage,
						...(result.errorCode && { errorCode: result.errorCode }),
						...(executionFailure && { executionFailure }),
						errorDetails,
						...entitlementStructuredContent(result.error),
						logs: result.logs ?? [],
						...(rawFetchHostNudges.length > 0
							? { warnings: rawFetchHostNudges }
							: {}),
						...buildMemoryStructuredContent(surfacedMemories),
						...ranOnFields,
					},
					isError: true,
				}
			}

			logMcpEvent({
				category: 'mcp',
				tool: 'execute',
				toolName: 'execute',
				outcome: 'success',
				durationMs,
				...mcpCallerFields,
				registeredCapabilityCount,
				sandboxError: false,
				context: activeStorageId ? { storageId: activeStorageId } : undefined,
			})
			const responseLimitBytes =
				responseLimit ?? defaultExecutionResponseLimitBytes
			input.executeTrace?.limit(
				responseLimitBytes,
				typeof result.result === 'string' ? result.result.length : undefined,
			)
			const {
				defaultMcpContentLimitBytes,
				extractMcpPassthrough,
				limitMcpContentBlocks,
				validateDownstreamMcpContentBlocks,
			} = await import('#mcp/downstream-mcp-result.ts')
			const passthrough = extractMcpPassthrough(result.result)
			const rawContent = passthrough?.content ?? null

			if (rawContent) {
				let validatedContent: Array<ContentBlock>
				try {
					validatedContent = validateDownstreamMcpContentBlocks(rawContent, {
						kind: 'execute',
						label: 'default export (__mcpContent)',
					})
				} catch (error) {
					const message = getErrorMessage(error)
					return {
						content: prependToolMetadataContent(resolvedConversationId, [
							{
								type: 'text',
								text: `Error: ${message}`,
							},
							...formatSurfacedMemoriesMarkdown(surfacedMemories),
							...ranOnContent,
						]),
						structuredContent: {
							conversationId: resolvedConversationId,
							timing,
							...follow,
							returnedBytes: 0,
							error: message,
							result: passthrough?.structuredResult ?? null,
							logs: result.logs ?? [],
							...buildMemoryStructuredContent(surfacedMemories),
							...ranOnFields,
						},
						isError: true,
					}
				}

				const contentLimited = limitMcpContentBlocks(
					validatedContent,
					defaultMcpContentLimitBytes,
				)
				if (!contentLimited.ok) {
					input.executeTrace?.limited(
						contentLimited.returnedBytes,
						true,
						defaultMcpContentLimitBytes,
					)
					return {
						content: prependToolMetadataContent(resolvedConversationId, [
							{
								type: 'text',
								text: `Error: ${contentLimited.note}`,
							},
							...formatSurfacedMemoriesMarkdown(surfacedMemories),
							...ranOnContent,
						]),
						structuredContent: {
							conversationId: resolvedConversationId,
							timing,
							...follow,
							returnedBytes: contentLimited.returnedBytes,
							truncated: true,
							note: contentLimited.note,
							result: passthrough?.structuredResult ?? null,
							logs: result.logs ?? [],
							...buildMemoryStructuredContent(surfacedMemories),
							...ranOnFields,
						},
						isError: true,
					}
				}

				const companionLimited =
					passthrough?.structuredResult === undefined ||
					passthrough.structuredResult === null
						? null
						: limitExecutionResultValue(
								passthrough.structuredResult,
								responseLimitBytes,
							)
				const returnedBytes =
					contentLimited.returnedBytes + (companionLimited?.returnedBytes ?? 0)
				input.executeTrace?.limited(
					returnedBytes,
					contentLimited.truncated || !!companionLimited?.truncated,
					defaultMcpContentLimitBytes,
				)
				const isError = passthrough?.isError ?? false
				const truncationNote =
					contentLimited.truncated && companionLimited?.truncated
						? `${contentLimited.note} ${companionLimited.note}`
						: contentLimited.truncated
							? contentLimited.note
							: companionLimited?.truncated
								? companionLimited.note
								: undefined
				if (evidenceSource === 'live' && !isError) {
					await scheduleFleetExecuteLastSuccess({
						waitUntil,
						kv: env.BUNDLE_ARTIFACTS_KV,
					})
				}

				return {
					content: prependToolMetadataContent(resolvedConversationId, [
						...contentLimited.blocks,
						...formatRawFetchHostNudgeContent(rawFetchHostNudges),
						...formatSurfacedMemoriesMarkdown(surfacedMemories),
						...ranOnContent,
					]),
					structuredContent: {
						conversationId: resolvedConversationId,
						timing,
						...follow,
						returnedBytes,
						...(truncationNote
							? {
									truncated: true,
									note: truncationNote,
								}
							: {}),
						result: companionLimited
							? companionLimited.value
							: (passthrough?.structuredResult ?? null),
						logs: result.logs ?? [],
						...(rawFetchHostNudges.length > 0
							? { warnings: rawFetchHostNudges }
							: {}),
						...buildMemoryStructuredContent(surfacedMemories),
						...ranOnFields,
					},
					isError,
				}
			}

			// A module that returns `__kodyApp` asks for UI: the marker leaves
			// the model-visible result and becomes the app shell's payload.
			const kodyAppSplit = passthrough
				? null
				: splitKodyAppMarker(result.result)
			const kodyApp = kodyAppSplit
				? await resolveKodyAppPayload({
						env,
						callerContext,
						marker: kodyAppSplit.marker,
					})
				: null
			const kodyAppFields =
				kodyApp && 'payload' in kodyApp
					? { kodyApp: kodyApp.payload }
					: kodyApp
						? { warnings: [...rawFetchHostNudges, kodyApp.error] }
						: {}
			const limitedResult = limitExecutionResultValue(
				kodyAppSplit ? kodyAppSplit.rest : result.result,
				responseLimitBytes,
			)
			const markerOnlyPassthrough =
				passthrough &&
				(passthrough.isError || passthrough.structuredResult !== null)
					? passthrough
					: null
			const structuredResultValue = markerOnlyPassthrough
				? limitExecutionResultValue(
						markerOnlyPassthrough.structuredResult ?? {},
						responseLimitBytes,
					)
				: limitedResult
			input.executeTrace?.limited(
				structuredResultValue.returnedBytes,
				structuredResultValue.truncated,
			)
			const isError = markerOnlyPassthrough?.isError ?? false
			if (evidenceSource === 'live' && !isError) {
				await scheduleFleetExecuteLastSuccess({
					waitUntil,
					kv: env.BUNDLE_ARTIFACTS_KV,
				})
			}

			return {
				content: prependToolMetadataContent(resolvedConversationId, [
					{
						type: 'text',
						text: formatLimitedExecutionOutput({
							value: structuredResultValue.value,
							truncated: structuredResultValue.truncated,
							note: structuredResultValue.note,
							displayText: structuredResultValue.displayText,
						}),
					},
					...ranOnContent,
					...formatRawFetchHostNudgeContent(rawFetchHostNudges),
					...formatSurfacedMemoriesMarkdown(surfacedMemories),
				]),
				structuredContent: {
					conversationId: resolvedConversationId,
					timing,
					...follow,
					returnedBytes: structuredResultValue.returnedBytes,
					...(structuredResultValue.truncated
						? {
								truncated: true,
								note: structuredResultValue.note,
							}
						: {}),
					result: structuredResultValue.value,
					logs: result.logs ?? [],
					...ranOnFields,
					...(rawFetchHostNudges.length > 0
						? { warnings: rawFetchHostNudges }
						: {}),
					...kodyAppFields,
					...buildMemoryStructuredContent(surfacedMemories),
				},
				isError,
			}
		}
	}
}

function normalizeExecuteIdempotencyKey(
	value: string | undefined,
): string | null {
	const trimmed = value?.trim()
	if (!trimmed) return null
	return trimmed.slice(0, runRecordMaxIdempotencyKeyLength)
}

/** The context a detached run is on; cloud runs have no context to cancel. */
function runningContextName(metadata: unknown) {
	if (!metadata || typeof metadata !== 'object') return null
	const { id, name } = metadata as { id?: unknown; name?: unknown }
	return typeof id === 'string' && id !== 'cloud' && typeof name === 'string'
		? name
		: null
}

function buildTransportBudgetFollowResponse(input: {
	conversationId: string
	timing: {
		startedAt: string
		endedAt: string
		durationMs: number
	}
	runId: string
	idempotencyKey: string
	memories: Parameters<typeof formatSurfacedMemoriesMarkdown>[0]
	executionContext?: unknown
	detachedWorkLimitMs?: number
}) {
	const { ranOnContent, ranOnFields } = ranOnParts(input.executionContext, {
		running: true,
	})
	const poll = `Poll runGet with that id; once it finishes, runGet's result field holds the return value.`
	const base = input.idempotencyKey
		? `Execute is still running (runId: ${input.runId}). ${poll} Retrying execute with idempotencyKey "${input.idempotencyKey}" reads this run instead of starting another mutation.`
		: `Execute is still running (runId: ${input.runId}). ${poll} Do not start another mutation for this call.`
	const limit =
		input.detachedWorkLimitMs === undefined
			? ''
			: ` It has about ${String(Math.round(input.detachedWorkLimitMs / 1000))}s more before it stops with a timeout. Longer work belongs in a workflow or local CLI execute.`
	const contextName = runningContextName(input.executionContext)
	const text = contextName
		? `${base}${limit} To stop it, call executionContextRunCancel with id "${contextName}" and that run_id.`
		: `${base}${limit}`
	return {
		content: prependToolMetadataContent(input.conversationId, [
			{ type: 'text' as const, text },
			...ranOnContent,
			...formatSurfacedMemoriesMarkdown(input.memories),
		]),
		structuredContent: {
			conversationId: input.conversationId,
			timing: input.timing,
			runId: input.runId,
			...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
			inProgress: true as const,
			status: 'running' as const,
			...buildMemoryStructuredContent(input.memories),
			...ranOnFields,
		},
		isError: false,
	}
}

function executeFailureContent(
	failure: ReturnType<typeof classifyExecuteFailure>,
): Array<ContentBlock> {
	return failure ? [{ type: 'text', text: failure.message }] : []
}

function buildKeyedExecuteLookupResponse(input: {
	run: RunRecord
	orgSlug?: string | null
	conversationId: string
	timing: {
		startedAt: string
		endedAt: string
		durationMs: number
	}
}) {
	if (input.run.status === 'running') {
		const running = ranOnParts(input.run.metadata['executionContext'], {
			running: true,
		})
		return {
			content: prependToolMetadataContent(input.conversationId, [
				{
					type: 'text',
					text: `Execute still in progress (runId: ${input.run.id}). Poll runGet with that id, or retry with the same idempotencyKey.`,
				},
				...running.ranOnContent,
			]),
			structuredContent: {
				conversationId: input.conversationId,
				timing: input.timing,
				runId: input.run.id,
				...(input.run.idempotencyKey
					? { idempotencyKey: input.run.idempotencyKey }
					: {}),
				inProgress: true,
				status: 'running' as const,
				...running.ranOnFields,
			},
			isError: false,
		}
	}

	const retainedResult = input.run.metadata['result']
	const { ranOnContent, ranOnFields } = ranOnParts(
		input.run.metadata['executionContext'],
	)
	if (input.run.status === 'error') {
		const executionFailure = readExecuteFailure(input.run.metadata)
		const errorMessage =
			input.run.errorMessage ?? 'Execute failed (replayed from run record).'
		const replayedError = new Error(errorMessage)
		if (input.run.errorName) replayedError.name = input.run.errorName
		const errorDetails = getExecutionErrorDetails(replayedError, {
			orgSlug: input.orgSlug,
			adHocExecute: true,
		})
		return {
			content: prependToolMetadataContent(input.conversationId, [
				{
					type: 'text',
					text: `Error: ${errorMessage}`,
				},
				...executeFailureContent(executionFailure),
				...ranOnContent,
			]),
			structuredContent: {
				conversationId: input.conversationId,
				timing: input.timing,
				runId: input.run.id,
				...(input.run.idempotencyKey
					? { idempotencyKey: input.run.idempotencyKey }
					: {}),
				replayed: true,
				returnedBytes: 0,
				error: errorMessage,
				...(executionFailure && { executionFailure }),
				...(input.run.errorName ? { errorName: input.run.errorName } : {}),
				...(errorDetails ? { errorDetails } : {}),
				...entitlementStructuredContent(replayedError),
				...(retainedResult !== undefined ? { result: retainedResult } : {}),
				logs: [] as Array<unknown>,
				...ranOnFields,
			},
			isError: true,
		}
	}

	return {
		content: prependToolMetadataContent(input.conversationId, [
			{
				type: 'text',
				text: formatLimitedExecutionOutput({
					value: retainedResult,
					truncated: false,
					note: undefined,
					displayText: undefined,
				}),
			},
			...ranOnContent,
		]),
		structuredContent: {
			conversationId: input.conversationId,
			timing: input.timing,
			runId: input.run.id,
			...(input.run.idempotencyKey
				? { idempotencyKey: input.run.idempotencyKey }
				: {}),
			replayed: true,
			returnedBytes: 0,
			result: retainedResult,
			logs: [] as Array<unknown>,
			...ranOnFields,
		},
		isError: false,
	}
}

function isRunMetadata(value: unknown): value is ExecutionContextRunMetadata {
	if (typeof value !== 'object' || value === null) return false
	return Array.isArray((value as Partial<ExecutionContextRunMetadata>).attempts)
}

/**
 * `ranOn` (and the legacy `executionContext`) plus its human line.
 * Permanent: stored data or clients from before this change still exist.
 */
function ranOnParts(metadata: unknown, options: { running?: boolean } = {}) {
	const ranOn = ranOnFromMetadata(metadata)
	return {
		ranOnContent: [
			{ type: 'text' as const, text: describeRanOn(ranOn, options) },
		],
		ranOnFields: {
			ranOn,
			...(isRunMetadata(metadata) ? { executionContext: metadata } : {}),
		},
	}
}

function formatRawFetchHostNudgeContent(nudges: Array<string>) {
	if (nudges.length === 0) return []
	return [
		{
			type: 'text' as const,
			text: nudges.join('\n'),
		},
	]
}

function agentlessNudgeState(): McpRegistrationAgent {
	return {
		state: {},
		setState() {},
	} as unknown as McpRegistrationAgent
}

async function resolveRawFetchHostNudges(input: {
	agent: McpRegistrationAgent
	env: Env
	callerContext: ReturnType<McpRegistrationAgent['getCallerContext']>
	conversationId: string
	hostCounts: ReadonlyMap<string, number>
	usedIntegrationAuthHelpers?: boolean
}): Promise<Array<string>> {
	if (input.hostCounts.size === 0) return []

	const statefulAgent = input.agent as McpRegistrationAgent & {
		state?: {
			rawFetchHostNudges?: RawFetchHostNudgeState
		}
		setState?: (state: {
			rawFetchHostNudges?: RawFetchHostNudgeState
			[key: string]: unknown
		}) => void
	}
	const applied = applyRawFetchHostCounts({
		state: statefulAgent.state?.rawFetchHostNudges,
		conversationId: input.conversationId,
		hostCounts: input.hostCounts,
		usedIntegrationAuthHelpers: input.usedIntegrationAuthHelpers,
	})
	if (typeof statefulAgent.setState === 'function') {
		statefulAgent.setState({
			...statefulAgent.state,
			rawFetchHostNudges: applied.state,
		})
	}
	return applied.nudges
}

type ReadMonthlyUsage = (
	ownerId: string,
	now: Date,
) => Promise<MonthlyComputeUsage>

/**
 * Monthly compute heads-up on a hosted execute that starts a new worker,
 * for an org with usage warnings enabled, a credit wallet, and at least
 * 80% of its included monthly unique worker-days used.
 */
async function resolveComputeIncludeHeadsUp(input: {
	env: Env
	callerContext: ReturnType<McpRegistrationAgent['getCallerContext']>
	claimed: ClaimedExecuteUsage | null
	readMonthlyUsage: ReadMonthlyUsage
}): Promise<Array<string>> {
	if (dailyFreshWorkersFromClaim(input.claimed?.usage) === null) return []
	const ownerId = input.callerContext.request?.org.id ?? null
	const kv = input.env.BUNDLE_ARTIFACTS_KV
	if (!ownerId || !kv) return []
	try {
		const now = input.claimed?.claimedAt ?? new Date()
		const key = computeIncludeHeadsUpKvKey(ownerId, now)
		if (await kv.get(key)) return []
		if (
			!(await planLimitAgentHeadsUpEnabled(input.env.APP_DB, {
				orgId: ownerId,
				userId: input.callerContext.user?.userId,
			}))
		) {
			return []
		}
		const [entitlement, usage] = await Promise.all([
			getCachedUserEntitlement(input.env.APP_DB, {
				userId: ownerId,
				email: entitlementEmailForOwner(input.callerContext, ownerId),
			}),
			input.readMonthlyUsage(ownerId, now),
		])
		const slug = input.callerContext.request?.org.slug
		const usageUrl = new URL(
			slug ? orgUsagePath(slug) : '/account/usage',
			input.callerContext.baseUrl,
		).toString()
		const text = formatComputeIncludeHeadsUp({
			used: usage.unique_worker_days,
			include: monthlyIncludeForPreferLocalNudge(entitlement, now),
			creditWallet: entitlement.creditWallet,
			usageUrl,
		})
		if (!text) return []
		await kv.put(key, String(now.getTime()), {
			expirationTtl: computeIncludeHeadsUpClaimTtlSeconds,
		})
		return [text]
	} catch (error: unknown) {
		console.warn('compute-include-heads-up-failed', error)
		return []
	}
}

async function resolvePreferLocalExecuteNudges(input: {
	agent: McpRegistrationAgent
	env: Env
	callerContext: ReturnType<McpRegistrationAgent['getCallerContext']>
	conversationId: string
	claimed: ClaimedExecuteUsage | null
	readMonthlyUsage: ReadMonthlyUsage
}): Promise<Array<string>> {
	if (isKnownWebOnlyMcpClient(input.callerContext.oauthClientId)) {
		return []
	}
	const dailyFreshWorkers = dailyFreshWorkersFromClaim(input.claimed?.usage)
	if (dailyFreshWorkers === null) return []

	const statefulAgent = input.agent as McpRegistrationAgent & {
		state?: {
			preferLocalExecuteNudgeConversationIds?: Array<string>
		}
		setState?: (state: {
			preferLocalExecuteNudgeConversationIds?: Array<string>
			[key: string]: unknown
		}) => void
	}
	const priorIds = statefulAgent.state?.preferLocalExecuteNudgeConversationIds
	if (
		Array.isArray(priorIds) &&
		priorIds.includes(input.conversationId.trim())
	) {
		return []
	}

	let monthlyUniqueWorkerDays: number | null = null
	let monthlyInclude: number | null = null
	const ownerId = input.callerContext.request?.org.id ?? null
	if (
		ownerId &&
		!shouldTipPreferLocalExecuteNudge({
			dailyFreshWorkers,
			monthlyUniqueWorkerDays: null,
			monthlyInclude: null,
		})
	) {
		try {
			const now = input.claimed?.claimedAt ?? new Date()
			const [entitlement, usage] = await Promise.all([
				getCachedUserEntitlement(input.env.APP_DB, {
					userId: ownerId,
					email: entitlementEmailForOwner(input.callerContext, ownerId),
				}),
				input.readMonthlyUsage(ownerId, now),
			])
			monthlyUniqueWorkerDays = usage.unique_worker_days
			monthlyInclude = monthlyIncludeForPreferLocalNudge(entitlement, now)
		} catch (error: unknown) {
			console.warn('prefer-local-execute-nudge-monthly-read-failed', error)
		}
	}

	const shouldTip = shouldTipPreferLocalExecuteNudge({
		dailyFreshWorkers,
		monthlyUniqueWorkerDays,
		monthlyInclude,
	})
	const applied = applyPreferLocalExecuteNudge({
		state: {
			conversationIds: Array.isArray(priorIds) ? priorIds : [],
		},
		conversationId: input.conversationId,
		shouldTip,
	})
	if (typeof statefulAgent.setState === 'function' && shouldTip) {
		statefulAgent.setState({
			...statefulAgent.state,
			preferLocalExecuteNudgeConversationIds: applied.state.conversationIds,
		})
	}
	return applied.nudges
}

/** Context notices that are new or changed for the caller, once per fingerprint. */
async function executeContextNotices(
	env: Env,
	callerContext: McpCallerContext,
	ranOn: ExecuteRanOn,
) {
	const userId = callerContext.user?.userId
	const org = callerContext.request?.org
	if (ranOn.kind !== 'context' || !userId || !org?.slug) return []
	const slug = org.slug
	try {
		const { takeUndeliveredNotices, noticePayload } =
			await import('#worker/execution-contexts/notices.ts')
		const notices = await takeUndeliveredNotices(env.APP_DB, {
			userId,
			orgId: org.id,
			surface: 'execute',
			contextId: ranOn.id,
		})
		return notices.map((notice) =>
			noticePayload(
				notice,
				`${callerContext.baseUrl}${orgResourcePath(slug, 'execution-contexts', notice.contextId)}`,
			),
		)
	} catch (error) {
		reportHandledError('execute-context-notices', error)
		return []
	}
}
