// effect-edge: MCP SDK execute tool callback
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as DateTime from 'effect/DateTime'
import * as Fiber from 'effect/Fiber'
import * as Exit from 'effect/Exit'
import * as Result from 'effect/Result'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { callerOrgSessionAnalyticsEnabled } from '#worker/session-analytics/consent.ts'
import {
	importedPackageNames,
	observeSessionToolCall,
} from '#worker/session-analytics/record.ts'
import { walletGuardActorUserId } from '#worker/wallet-guard/enforce.ts'
import { attachGuestResultBlock } from '#worker/guest/guest-result-block.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { ExecutionContextError } from '#worker/execution-contexts/errors.ts'
import { loadOrgUsageWarningsEnabled } from '#worker/orgs/usage-warnings.ts'
import {
	computeIncludeHeadsUpClaimTtlSeconds,
	computeIncludeHeadsUpKvKey,
	formatComputeIncludeHeadsUp,
} from '#mcp/compute-include-heads-up.ts'
import { orgResourcePath, orgUsagePath } from '#universal/org-pages.ts'
import { executionContextsFlagKey } from '#worker/execution-contexts/flag.ts'
import {
	type ExecuteRoutingArgs,
	executeRoutingInputFields,
	routeExecuteForCaller,
} from '#worker/execution-contexts/execute-routing.ts'
import {
	describeRanOn,
	describeRanOnWithWorkerUnits,
	ranOnFromMetadata,
	type ExecuteRanOn,
	type ExecutionContextRunMetadata,
} from '#worker/execution-contexts/routing.ts'
import * as Sentry from '@sentry/cloudflare'
import type {
	ContentBlock,
	ToolAnnotations,
} from '@modelcontextprotocol/sdk/types.js'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	callerFeatureFlagEvaluationError,
	callerFeatureFlagEvaluationFailure,
	resolveCallerFeatureFlags,
} from '#mcp/capabilities/access-control.ts'
import { runWithRequestPermissions } from '#worker/authorization/authorize.ts'
import { buildExecuteAttributionMetadata } from '#worker/run-records/execute-attribution.ts'
import { executeToolDescription } from '#mcp/instructions/execute-tool-description.ts'
import {
	defaultExecutionResponseLimitBytes,
	formatLimitedExecutionOutput,
	limitExecutionResultValue,
	formatExecutionOutput,
	getExecutionErrorDetails,
	createExecutorSandboxTimeoutMessage,
} from '#mcp/executor.ts'
import { entitlementStructuredContent } from '#mcp/entitlement-metadata.ts'
import {
	defaultMcpContentLimitBytes,
	extractMcpPassthrough,
	limitMcpContentBlocks,
	validateDownstreamMcpContentBlocks,
} from '#mcp/downstream-mcp-result.ts'
import { getCapabilityRegistryForContext } from '#mcp/capabilities/registry.ts'
import { getInboundRequestSignal } from '#mcp/inbound-request-signal.ts'
import { runModuleWithRegistry } from '#mcp/run-kody-registry.ts'
import {
	credentialCallMapSchema,
	normalizeCredentialCallMap,
	type CredentialCallMapInput,
} from '#worker/credentials/credential-call-map.ts'
import type { McpRegistrationAgent } from '#mcp/mcp-registration-agent.ts'
import {
	createProgressReporter,
	reportCapabilityProgress,
	type McpToolCallExtra,
} from '#mcp/progress.ts'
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
import {
	finishToolTiming,
	readMonotonicTimeMs,
	startToolTiming,
} from './tool-timing.ts'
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
import { readMonthlyComputeUsage } from '#worker/billing/compute-overage-usage.ts'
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
import { scheduleFleetExecuteLastSuccess } from '#worker/execute-health-heartbeat.ts'
import { recordApiRequestProgress } from '#worker/open-api/request-progress.ts'
import { executeRunProgressStep } from '@kody-internal/shared/api-request-progress.ts'
import {
	entitlementEmailForOwner,
	ownerIdFromCaller,
} from '#worker/request-context/owner-id.ts'
import type { StructuredContentFromFields } from './mcp-tool-output.ts'

export const executeTool = {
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
	error: z
		.string()
		.optional()
		.describe('Error summary when execution failed (isError is set).'),
	errorName: z.string().optional().describe('Error name for replayed errors.'),
	errorDetails: z
		.unknown()
		.optional()
		.describe('Structured details for sandbox errors.'),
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
			'Server guidance, e.g. raw-fetch host nudges, or the once-a-month usage heads-up when this workspace has used 80% or more of its included Worker compute.',
		),
	memories: z
		.unknown()
		.optional()
		.describe('Relevant stored memories surfaced for this call.'),
	ranOn: z
		.unknown()
		.optional()
		.describe(
			'Where the run happened, on every routed response (input errors before routing may omit it): { kind: "cloud" | "context", id: "cloud" | context id, name: "Kody cloud" | context name, yours?, timing?, attempts, fellBackToCloud, workerUnits? }. workerUnits is the Worker compute units charged by the worker of this call: 0 on an execution context or when that worker already ran today, 1 when Kody cloud started it today; omitted while a cloud run is still in progress. attempts lists contexts that passed on it (offline, busy, skipped, or lost: it dropped before it started the run, so the run moved to the next target) with reasons. timing (ms, context runs that reported it): queueMs, setupMs (packageGraphMs, packageGraphCached), executeMs and daemonMs on the machine, serverMs on Kody, transitMs = serverMs - daemonMs for dispatch plus return.',
		),
	executionContext: z
		.unknown()
		.optional()
		.describe(
			'Legacy detail for runs that involved an execution context (same attempts and fellBackToCloud as ranOn). Prefer ranOn.',
		),
}

export type ExecuteToolStructuredContent = StructuredContentFromFields<
	typeof executeToolOutputSchema
>

/** Longest a detached context run waits for its main run record to start. */
const runRecordStartWaitMs = 2_000

const executeCodeRequiredMessage =
	'execute requires `code`: a single ESM module string with a default export.'

function executeCodeMissingError(issue: { input: unknown }) {
	return issue.input === undefined ? executeCodeRequiredMessage : undefined
}

const executeCodeFieldDescription =
	'Single ESM module string with imports/exports and a default export to execute. Imports may be arbitrary npm packages compatible with the Cloudflare Workers runtime; prefer packages over rewriting helpers.'

export const registerExecuteTool = Effect.fn('mcp.registerExecuteTool')(
	function* (agent: McpRegistrationAgent) {
		const icons = buildKodyToolIcons(agent.getCallerContext().baseUrl)
		const featureFlags = yield* legacy('resolveCallerFeatureFlags', () =>
			resolveCallerFeatureFlags(agent.getEnv(), agent.getCallerContext()),
		)
		const executionContextsEnabled =
			featureFlags[executionContextsFlagKey] === true
		const sessionAnalyticsEnabled = yield* legacy(
			'callerOrgSessionAnalyticsEnabled',
			() =>
				callerOrgSessionAnalyticsEnabled(
					agent.getEnv(),
					agent.getCallerContext(),
				),
		)
		agent.server.registerTool(
			executeTool.name,
			{
				title: executeTool.title,
				description: executeTool.description,
				outputSchema: executeToolOutputSchema,
				...(icons ? { icons } : {}),
				inputSchema: z.object({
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
					...(executionContextsEnabled ? executeRoutingInputFields : {}),
				}),
				annotations: executeTool.annotations,
			},
			(args, toolExtra) =>
				runEdge(
					runExecuteToolCall({
						env: agent.getEnv(),
						callerContext: agent.getCallerContext(),
						loopbackExports: agent.getLoopbackExports(),
						waitUntil: agent.waitUntil?.bind(agent),
						mcpAgent: agent,
						detachedWorkLimitMs: agent.detachedWorkLimitMs,
						args,
						extra: toolExtra,
					}),
				),
		)
	},
)

export type ExecuteToolCallArgs = {
	code?: string
	params?: Record<string, unknown>
	responseLimit?: number
	conversationId?: string
	memoryContext?: z.infer<typeof memoryContextInputField>
	idempotencyKey?: string
	credentials?: CredentialCallMapInput
} & ExecuteRoutingArgs

export function runExecuteToolCall(
	input: Parameters<typeof runExecuteToolCallUnobserved>[0],
) {
	return legacy('observeSessionToolCall.execute', () =>
		observeSessionToolCall({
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
			run: () => runEdge(runExecuteToolCallUnobserved(input)),
		}),
	)
}

const runExecuteToolCallUnobserved = Effect.fn(
	'mcp.runExecuteToolCallUnobserved',
)(function* (input: {
	env: Env
	callerContext: ReturnType<McpRegistrationAgent['getCallerContext']>
	loopbackExports: Cloudflare.Exports
	waitUntil?: (promise: Promise<unknown>) => void
	mcpAgent?: McpRegistrationAgent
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
	let claimedRunHandle: RunRecordHandle | null = null
	let runRowOwned = false
	let transportDetached = false
	let detachTransportAfterResponse = false
	let transportSignal: ReturnType<typeof createDetachableAbortSignal> | null =
		null
	let claimedExecuteUsage: ClaimedExecuteUsage | null = null
	let chargedWorkerUnits = 0
	let detachedWork: Fiber.Fiber<unknown, unknown> | null = null
	const transportBudgetMs = input.transportBudgetMs
	const executionResponse = yield* runExecuteToolWithErrorBoundary()
	const withUsage = yield* attachExecuteUsage(
		attachWorkerUnits(executionResponse),
	)
	const response = yield* legacy('attachGuestResultBlock.execute', () =>
		attachGuestResultBlock(withUsage, { env, callerContext }),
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
		yield* scheduleDetachedWorkDeadline(signalAfterResponse)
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
		const work = detachedWork as Fiber.Fiber<unknown, unknown> | null
		if (limitMs === undefined || !work || detachable.signal.aborted)
			return Effect.void
		const deadline = Effect.sleep(limitMs).pipe(
			Effect.andThen(
				Effect.sync(() => {
					const elapsedMs = readMonotonicTimeMs() - timingStart.startedAtMs
					const error = new Error(
						createExecutorSandboxTimeoutMessage(
							Math.max(1, Math.round(elapsedMs / 1000)) * 1000,
						),
					)
					error.name = 'TimeoutError'
					detachable.abort(error)
				}),
			),
		)
		return Effect.forkDetach(Effect.raceFirst(Fiber.await(work), deadline), {
			startImmediately: true,
		})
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

	function attachExecuteUsage<
		Response extends { structuredContent: Record<string, unknown> },
	>(response: Response) {
		return Effect.gen(function* () {
			const ownerId = ownerIdFromCaller(callerContext)
			if (!callerContext.user?.userId || !ownerId) return response
			const now = yield* DateTime.nowAsDate
			const usage =
				claimedUsageForNow(claimedExecuteUsage, now) ??
				(yield* legacy('readExecuteUniqueWorkerUsage', () =>
					readExecuteUniqueWorkerUsage({
						db: env.APP_DB,
						env,
						userId: ownerId,
						email: entitlementEmailForOwner(callerContext, ownerId),
						now,
					}),
				).pipe(
					Effect.catch((error) =>
						Effect.sync(() => {
							console.warn('execute-usage-read-failed', error)
							return null
						}),
					),
				))
			if (!usage) return response
			return {
				...response,
				structuredContent: {
					...response.structuredContent,
					usage: buildExecuteUsageReport(usage, now),
				},
			}
		})
	}

	function runExecuteToolWithErrorBoundary() {
		return runExecuteTool().pipe(
			Effect.catchCause((failure) =>
				Effect.gen(function* () {
					const cause = Cause.squash(failure)
					// Setup failures (registry build, module bundling, executor
					// creation) must return a structured MCP error instead of an
					// unhandled rejection, mirroring the search tool boundary.
					// Finalize any pre-claimed keyed run so retries can replay the
					// error instead of seeing a stuck `running` row.
					// Nested-function assignments are invisible to TS control-flow
					// analysis on the outer `let`, so reassert the declared type.
					const claimedHandle = claimedRunHandle as RunRecordHandle | null
					// Setup failures happen before sandbox work: release the key so
					// a later retry is not poisoned by a non-sandbox error. A
					// transport-budget detach already handed the caller this run,
					// so abandoning it would delete the handle they are polling.
					if (claimedHandle && !transportDetached) {
						yield* legacy('abandonRunRecord.executeFailure', () =>
							abandonRunRecord({ env, handle: claimedHandle }),
						)
					}
					const timing = finishToolTiming(timingStart)
					const error =
						cause instanceof Error ? cause : new Error(String(cause))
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
						]),
						structuredContent: {
							conversationId: resolvedConversationId,
							timing,
							error: error.message,
							...(errorDetails ? { errorDetails } : {}),
							...entitlementStructuredContent(error),
							...executeAdmissionStructuredContent(error),
							...(error instanceof ExecutionContextError
								? { errorCode: error.code, ...error.details }
								: {}),
						},
						isError: true,
					}
				}),
			),
		)
	}

	function runExecuteTool() {
		return Effect.gen(function* () {
			const normalizedIdempotencyKey =
				normalizeExecuteIdempotencyKey(idempotencyKey)
			// Look up an existing keyed execute run before admission so
			// transport-timeout retries can replay / report in-progress
			// without spending the runaway brake or loading a worker.
			const storageOwnerId = ownerIdFromCaller(callerContext)
			const entitlementEmail = entitlementEmailForOwner(
				callerContext,
				storageOwnerId,
			)
			if (normalizedIdempotencyKey && storageOwnerId) {
				const existing = yield* legacy('getRunRecordByIdempotencyKey', () =>
					getRunRecordByIdempotencyKey({
						env,
						userId: storageOwnerId,
						idempotencyKey: normalizedIdempotencyKey,
						surface: 'execute',
					}),
				)
				if (existing) {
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
			// next call even when the tool was registered earlier. Plan lookup overlaps that read. The daily counter is spent
			// only after the read succeeds — an evaluation failure is
			// fail-closed and must not consume quota.
			const liveFlagsWork = yield* Effect.forkChild(
				legacy('resolveCallerFeatureFlags.execute', () =>
					resolveCallerFeatureFlags(env, callerContext),
				),
				{ startImmediately: true },
			)
			const entitlementPrefetch = callerContext.user?.userId
				? getCachedUserEntitlement(env.APP_DB, {
						userId: storageOwnerId,
						email: entitlementEmail,
					}).then(
						() => undefined,
						() => undefined,
					)
				: null
			const liveFlags = yield* Fiber.join(liveFlagsWork)
			const flagFailure = yield* legacy(
				'callerFeatureFlagEvaluationFailure',
				() => callerFeatureFlagEvaluationFailure(env, callerContext),
			)
			if (flagFailure) {
				return yield* Effect.fail(
					callerFeatureFlagEvaluationError(flagFailure.cause),
				)
			}
			void entitlementPrefetch
			// Registry assembly starts before quota to overlap the quota check.
			// It is awaited only after quota and a fresh idempotency claim, so a
			// denied call does not run bundled package code.
			const registryWork = yield* Effect.forkDetach(
				legacy('getCapabilityRegistryForContext.execute', () =>
					getCapabilityRegistryForContext({
						env,
						callerContext,
					}),
				),
				{ startImmediately: true },
			)
			const moduleCode = code?.trim() ? code : undefined
			if (!moduleCode) {
				return yield* Effect.fail(
					new McpCallerError(executeCodeRequiredMessage),
				)
			}
			const executeRunMetadata = {
				conversationId: resolvedConversationId,
				...buildExecuteAttributionMetadata(),
			}

			// Runaway and loop brakes before claim/bundling/sandbox so a refused call
			// costs nothing and does not poison a key. The plan cap counts
			// unique workers and is spent inside the executor, once the
			// worker id is known and before that worker loads.
			const claimWorkerDay =
				callerContext.user?.userId && storageOwnerId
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
										actorUsername:
											callerContext.request.actor?.username ?? null,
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
				Boolean(claimWorkerDay) && liveFlags[executionContextsFlagKey] === true
			const startAdmission = () =>
				Effect.forkDetach(
					claimWorkerDay
						? Effect.gen(function* () {
								const repeatKey = yield* executeRepeatKey({
									credential: callerContext.request?.credential ?? null,
									actorUserId:
										callerContext.request?.actor?.userId ??
										callerContext.user?.userId ??
										null,
									conversationId,
									code: moduleCode,
									params,
									credentials: normalizedCallMap,
								})
								return yield* admitHostedExecuteCall({
									env,
									ownerId: storageOwnerId,
									email: entitlementEmail,
									actorUserId: walletGuardActorUserId(callerContext.request),
									repeatKey,
								})
							})
						: Effect.void,
					{ startImmediately: true },
				)
			let admissionWork = deferAdmission ? null : yield* startAdmission()

			if (storageOwnerId) {
				// Claim or begin before sandbox work so a transport-budget
				// follow response already has a run id. Caller-supplied keys
				// stay on the awaited claim path. Omitted keys get a
				// server-assigned key without failing the call when RUN_LOG
				// cannot record one.
				if (admissionWork) yield* Fiber.join(admissionWork)
			}
			const executeStartedByLabel = input.startedByLabel?.trim() || null
			if (normalizedIdempotencyKey && storageOwnerId) {
				const claim = yield* legacy('claimRunRecord.execute', () =>
					claimRunRecord({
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
					}),
				)
				if (!claim) {
					return yield* Effect.fail(
						new Error(
							'Unable to claim execute idempotency key; RUN_LOG is unavailable.',
						),
					)
				}
				if (!claim.claimed) {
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
			let surfacedMemories: Effect.Success<
				ReturnType<typeof surfaceToolMemories>
			> | null = null
			let registeredCapabilityCount = 0
			const rawFetchHosts = createRawFetchHostSink()
			const credentialCallMapWarnings: Array<string> = []
			transportSignal = createDetachableAbortSignal(getInboundRequestSignal())
			const activeTransportSignal = transportSignal
			const recordDetachedExecuteFailure = (cause: unknown) =>
				Effect.gen(function* () {
					const handle = claimedRunHandle
					if (!handle) return
					const current = yield* legacy('getRunRecord.detachedExecute', () =>
						getRunRecord({
							env,
							userId: handle.userId,
							runId: handle.id,
						}),
					).pipe(Effect.orElseSucceed(() => null))
					if (current && current.run.status !== 'running') return
					// The caller already left with this run id. Persist the
					// failure for runGet even if the running row is not
					// readable yet. finish upserts the terminal row.
					yield* legacy('finishRunRecord.detachedExecute', () =>
						finishRunRecord({
							env,
							handle,
							status: 'error',
							error: cause,
						}),
					)
				}).pipe(
					Effect.catchCause((error) =>
						Effect.sync(() => {
							console.warn(
								'execute-transport-budget-finish-failed',
								Cause.squash(error),
							)
						}),
					),
				)
			const readTransportBudgetFollow = Effect.fnUntraced(function* (
				handle: RunRecordHandle,
			) {
				let started = false
				let current: { run: RunRecord } | null = null
				yield* Effect.gen(function* () {
					started = yield* legacy('ensureRunRecordStarted.followExecute', () =>
						ensureRunRecordStarted({ env, handle }),
					)
					current = yield* legacy('getRunRecord.followExecute', () =>
						getRunRecord({
							env,
							userId: handle.userId,
							runId: handle.id,
						}),
					)
				}).pipe(
					Effect.catchCause((error) =>
						Effect.sync(() => {
							console.warn(
								'execute-transport-budget-read-failed',
								Cause.squash(error),
							)
						}),
					),
				)
				const observed = current as { run: RunRecord } | null
				if (observed && observed.run.status !== 'running') {
					return {
						transportFollow: 'terminal' as const,
						run: observed.run,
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
				yield* reportCapabilityProgress(reportProgress, {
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
			})
			const routed = yield* legacy('routeExecuteForCaller', () =>
				routeExecuteForCaller({
					env,
					callerContext,
					args: input.args,
					enabled: liveFlags[executionContextsFlagKey] === true,
					runRecord: claimedRunHandle,
					code: moduleCode,
					params,
					conversationId: resolvedConversationId,
					credentials: normalizedCallMap,
					waitMs: remainingTransportBudgetMs({
						startedAtMs: timingStart.startedAtMs,
						budgetMs: transportBudgetMs,
					}),
					signal: activeTransportSignal.signal,
				}),
			)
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
				const handle = claimedRunHandle
				const started = handle
					? yield* Effect.raceFirst(
							legacy('ensureRunRecordStarted.routedExecute', () =>
								ensureRunRecordStarted({ env, handle }),
							).pipe(
								Effect.catch((error) =>
									Effect.sync(() => {
										console.warn('execute-context-run-start-failed', error)
										return false
									}),
								),
							),
							Effect.sleep(runRecordStartWaitMs).pipe(Effect.as(false)),
						)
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
				transportDetached = true
				const timing = finishToolTiming(timingStart)
				const ranOnContext = ranOnParts(routed.metadata)
				const notices = yield* executeContextNotices(
					env,
					callerContext,
					ranOnContext.ranOnFields.ranOn,
				)
				return {
					content: prependToolMetadataContent(resolvedConversationId, [
						...(routed.result.content as Array<ContentBlock>),
						...ranOnContext.ranOnContent,
					]),
					structuredContent: {
						...routed.result.structuredContent,
						conversationId: resolvedConversationId,
						timing,
						...(claimedRunHandle ? { runId: claimedRunHandle.id } : {}),
						...ranOnContext.ranOnFields,
						...(notices.length > 0 ? { notices } : {}),
					},
					isError: routed.result.isError,
				}
			}
			if (deferAdmission) {
				admissionWork = yield* startAdmission()
				yield* Fiber.join(admissionWork)
			}
			let transportBudgetFollow = false
			const admittedWork = Effect.gen(function* () {
				const [registry] = yield* Effect.all(
					[
						Fiber.join(registryWork),
						admissionWork ? Fiber.join(admissionWork) : Effect.void,
					],
					{ concurrency: 2 },
				)
				registeredCapabilityCount = Object.keys(
					registry.capabilityHandlers,
				).length
				surfacedMemories = yield* surfaceToolMemories({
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
				return yield* legacy('sentry.executeSpan', () =>
					Sentry.startSpan(
						{
							name: 'mcp.tool.execute',
							op: 'mcp.tool',
							attributes: {
								'mcp.tool': 'execute',
							},
						},
						() =>
							runEdge(
								Effect.gen(function* () {
									const execution = legacy(
										'runWithRequestPermissions.execute',
										() =>
											runWithRequestPermissions(
												{ env, request: callerContext.request },
												() =>
													runEdge(
														runModuleWithRegistry(
															env,
															callerContext,
															moduleCode,
															params,
															{
																executorExports: input.loopbackExports,
																capabilityRegistry: registry,
																rawFetchHostSink: rawFetchHosts.sink,
																conversationId: resolvedConversationId,
																runRecordHandle: claimedRunHandle,
																claimWorkerDay,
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
															},
														),
													),
											),
									)
									return yield* execution.pipe(
										Effect.tap((value) =>
											Effect.gen(function* () {
												if (transportDetached && !value.error) {
													const passthrough = extractMcpPassthrough(
														value.result,
													)
													if (!passthrough?.isError) {
														yield* legacy(
															'scheduleFleetExecuteLastSuccess.detached',
															() =>
																scheduleFleetExecuteLastSuccess({
																	waitUntil,
																	kv: env.BUNDLE_ARTIFACTS_KV,
																}),
														)
													}
												}
											}),
										),
										Effect.tapError((cause) =>
											Effect.gen(function* () {
												if (transportDetached) {
													yield* recordDetachedExecuteFailure(cause)
												}
											}),
										),
									)
								}).pipe(
									Effect.catchCause((failure) =>
										Effect.gen(function* () {
											const cause = Cause.squash(failure)
											if (transportDetached && claimedRunHandle) {
												const idempotencyKey = runRowOwned
													? (claimedRunHandle.context.idempotencyKey?.trim() ??
														'')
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
											if (isPreRunUsageDenial(cause))
												return yield* Effect.failCause(failure)
											// Bundling the caller-provided module (syntax errors,
											// unresolved imports) throws before the sandbox runs;
											// route it through the sandbox-error result path so it
											// is not logged as a platform failure. Finish a still-
											// running claimed row only — if the registry already
											// wrote a terminal row, do not double-finish.
											const handle = claimedRunHandle
											if (handle) {
												const current = yield* legacy(
													'getRunRecord.executeBundleFailure',
													() =>
														getRunRecord({
															env,
															userId: handle.userId,
															runId: handle.id,
														}),
												).pipe(Effect.orElseSucceed(() => null))
												if (!current || current.run.status === 'running') {
													yield* legacy(
														'finishRunRecord.executeBundleFailure',
														() =>
															finishRunRecord({
																env,
																handle,
																status: 'error',
																error: cause,
															}),
													)
												}
											}
											return {
												result: undefined,
												error: getErrorMessage(cause),
												logs: [],
												...(claimedRunHandle
													? { runId: claimedRunHandle.id }
													: {}),
											}
										}),
									),
								),
							),
					),
				)
			})
			const admittedFiber = yield* Effect.forkDetach(admittedWork, {
				startImmediately: true,
			})
			const observedAdmittedWork = yield* Effect.forkDetach(
				Fiber.await(admittedFiber).pipe(
					Effect.flatMap((outcome) =>
						Effect.gen(function* () {
							// Registry or memory can fail after we commit to a follow
							// response and before the sandbox promise exists. Record
							// that on the run the caller is polling. `transportDetached`
							// flips only after the usage read, which is too late.
							if (
								Exit.isSuccess(outcome) ||
								(!transportDetached && !transportBudgetFollow)
							)
								return
							yield* recordDetachedExecuteFailure(Cause.squash(outcome.cause))
						}),
					),
				),
				{ startImmediately: true },
			)
			if (waitUntil) waitUntil(runEdge(Fiber.join(observedAdmittedWork)))
			detachedWork = observedAdmittedWork
			let spanned:
				| Effect.Success<typeof admittedWork>
				| Effect.Success<ReturnType<typeof readTransportBudgetFollow>>
			if (!claimedRunHandle) {
				spanned = yield* Fiber.join(admittedFiber)
			} else {
				const remaining = remainingTransportBudgetMs({
					startedAtMs: timingStart.startedAtMs,
					budgetMs: transportBudgetMs,
				})
				const watched = watchExecuteTransport(admittedFiber, remaining)
				const settled = yield* watched.raced
				if (settled.kind === 'budget') {
					yield* Effect.yieldNow
					const peeked = watched.peek()
					if (peeked) {
						if (!peeked.ok) return yield* Effect.fail(peeked.error)
						spanned = peeked.value
					} else {
						// Stay attached while the run row is confirmed. A caller
						// cancel during that read must still stop the sandbox.
						// Detach only once the follow response is about to return,
						// so completing the HTTP response does not cancel the work.
						transportBudgetFollow = true
						const follow = yield* readTransportBudgetFollow(claimedRunHandle)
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
				} else if (settled.kind === 'settled') {
					spanned = settled.value
				} else {
					return yield* Effect.fail(settled.error)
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
			if (
				'transportFollow' in spanned &&
				spanned.transportFollow === 'running'
			) {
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
			const result = spanned
			const timing = {
				...finishToolTiming(timingStart),
				...('serverTiming' in result &&
				result.serverTiming &&
				result.serverTiming.length > 0
					? { serverTiming: result.serverTiming }
					: {}),
			}
			const durationMs = timing.durationMs
			const rawFetchHostNudges = [
				...credentialCallMapWarnings,
				...resolveRawFetchHostNudges({
					agent: input.mcpAgent ?? agentlessNudgeState(),
					env,
					callerContext,
					conversationId: resolvedConversationId,
					hostCounts: rawFetchHosts.hostCounts(),
					usedIntegrationAuthHelpers:
						codeUsesIntegrationAuthHelpers(moduleCode),
				}),
				...(yield* resolvePreferLocalExecuteNudges({
					agent: input.mcpAgent ?? agentlessNudgeState(),
					env,
					callerContext,
					conversationId: resolvedConversationId,
					claimed: claimedExecuteUsage,
				})),
				...(yield* resolveComputeIncludeHeadsUp({
					env,
					callerContext,
					claimed: claimedExecuteUsage,
				})),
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
			const passthrough = extractMcpPassthrough(result.result)
			const rawContent = passthrough?.content ?? null

			if (rawContent) {
				const validation = yield* Effect.try({
					try: () =>
						validateDownstreamMcpContentBlocks(rawContent, {
							kind: 'execute',
							label: 'default export (__mcpContent)',
						}),
					catch: (error) => error,
				}).pipe(Effect.result)
				if (Result.isFailure(validation)) {
					const message = getErrorMessage(validation.failure)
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
				const validatedContent = validation.success

				const contentLimited = limitMcpContentBlocks(
					validatedContent,
					defaultMcpContentLimitBytes,
				)
				if (!contentLimited.ok) {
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
				const isError = passthrough?.isError ?? false
				const truncationNote =
					contentLimited.truncated && companionLimited?.truncated
						? `${contentLimited.note} ${companionLimited.note}`
						: contentLimited.truncated
							? contentLimited.note
							: companionLimited?.truncated
								? companionLimited.note
								: undefined
				if (!isError) {
					yield* legacy('scheduleFleetExecuteLastSuccess', () =>
						scheduleFleetExecuteLastSuccess({
							waitUntil,
							kv: env.BUNDLE_ARTIFACTS_KV,
						}),
					)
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
						returnedBytes:
							contentLimited.returnedBytes +
							(companionLimited?.returnedBytes ?? 0),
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

			const limitedResult = limitExecutionResultValue(
				result.result,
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
			const isError = markerOnlyPassthrough?.isError ?? false
			if (!isError) {
				yield* legacy('scheduleFleetExecuteLastSuccess', () =>
					scheduleFleetExecuteLastSuccess({
						waitUntil,
						kv: env.BUNDLE_ARTIFACTS_KV,
					}),
				)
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
					...buildMemoryStructuredContent(surfacedMemories),
				},
				isError,
			}
		})
	}
})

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
			: ` It has about ${String(Math.round(input.detachedWorkLimitMs / 1000))}s more before it stops with a timeout. Longer work belongs in a workflow or execute --local.`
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

function resolveRawFetchHostNudges(input: {
	agent: McpRegistrationAgent
	env: Env
	callerContext: ReturnType<McpRegistrationAgent['getCallerContext']>
	conversationId: string
	hostCounts: ReadonlyMap<string, number>
	usedIntegrationAuthHelpers?: boolean
}): Array<string> {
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

/**
 * Monthly compute heads-up on a hosted execute that starts a new worker,
 * for an org with usage warnings enabled, a credit wallet, and at least
 * 80% of its included monthly Worker compute used.
 */
const resolveComputeIncludeHeadsUp = Effect.fnUntraced(function* (input: {
	env: Env
	callerContext: ReturnType<McpRegistrationAgent['getCallerContext']>
	claimed: ClaimedExecuteUsage | null
}) {
	if (dailyFreshWorkersFromClaim(input.claimed?.usage) === null) return []
	const ownerId = ownerIdFromCaller(input.callerContext)
	const kv = input.env.BUNDLE_ARTIFACTS_KV
	if (!ownerId || !kv) return []
	return yield* Effect.gen(function* () {
		const now = input.claimed?.claimedAt ?? (yield* DateTime.nowAsDate)
		const key = computeIncludeHeadsUpKvKey(ownerId, now)
		if (yield* legacy('getComputeIncludeHeadsUp', () => kv.get(key))) return []
		if (
			!(yield* legacy('loadOrgUsageWarningsEnabled', () =>
				loadOrgUsageWarningsEnabled(input.env.APP_DB, ownerId),
			))
		) {
			return []
		}
		const [entitlement, usage] = yield* Effect.all(
			[
				legacy('getCachedUserEntitlement.computeInclude', () =>
					getCachedUserEntitlement(input.env.APP_DB, {
						userId: ownerId,
						email: entitlementEmailForOwner(input.callerContext, ownerId),
					}),
				),
				legacy('readMonthlyComputeUsage.computeInclude', () =>
					readMonthlyComputeUsage({
						db: input.env.APP_DB,
						stableUserId: ownerId,
						month: preferLocalNudgeMonthKey(now),
					}),
				),
			],
			{ concurrency: 2 },
		)
		const slug = input.callerContext.request?.org.slug
		const usageUrl = new URL(
			slug ? orgUsagePath(slug) : '/account/usage',
			input.callerContext.baseUrl,
		).toString()
		const text = formatComputeIncludeHeadsUp({
			used: usage.uniqueWorkerDays,
			include: monthlyIncludeForPreferLocalNudge(entitlement, now),
			creditWallet: entitlement.creditWallet,
			usageUrl,
		})
		if (!text) return []
		yield* legacy('putComputeIncludeHeadsUp', () =>
			kv.put(key, String(now.getTime()), {
				expirationTtl: computeIncludeHeadsUpClaimTtlSeconds,
			}),
		)
		return [text]
	}).pipe(
		Effect.catchCause((error) =>
			Effect.sync(() => {
				console.warn('compute-include-heads-up-failed', Cause.squash(error))
				return []
			}),
		),
	)
})

const resolvePreferLocalExecuteNudges = Effect.fnUntraced(function* (input: {
	agent: McpRegistrationAgent
	env: Env
	callerContext: ReturnType<McpRegistrationAgent['getCallerContext']>
	conversationId: string
	claimed: ClaimedExecuteUsage | null
}) {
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
	const ownerId = ownerIdFromCaller(input.callerContext)
	if (
		ownerId &&
		!shouldTipPreferLocalExecuteNudge({
			dailyFreshWorkers,
			monthlyUniqueWorkerDays: null,
			monthlyInclude: null,
		})
	) {
		yield* Effect.gen(function* () {
			const now = input.claimed?.claimedAt ?? (yield* DateTime.nowAsDate)
			const entitlement = yield* legacy(
				'getCachedUserEntitlement.preferLocal',
				() =>
					getCachedUserEntitlement(input.env.APP_DB, {
						userId: ownerId,
						email: entitlementEmailForOwner(input.callerContext, ownerId),
					}),
			)
			const usage = yield* legacy('readMonthlyComputeUsage.preferLocal', () =>
				readMonthlyComputeUsage({
					db: input.env.APP_DB,
					stableUserId: ownerId,
					month: preferLocalNudgeMonthKey(now),
				}),
			)
			monthlyUniqueWorkerDays = usage.uniqueWorkerDays
			monthlyInclude = monthlyIncludeForPreferLocalNudge(entitlement, now)
		}).pipe(
			Effect.catchCause((error) =>
				Effect.sync(() => {
					console.warn(
						'prefer-local-execute-nudge-monthly-read-failed',
						Cause.squash(error),
					)
				}),
			),
		)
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
})

/** Context notices that are new or changed for the caller, once per fingerprint. */
const executeContextNotices = Effect.fnUntraced(function* (
	env: Env,
	callerContext: McpCallerContext,
	ranOn: ExecuteRanOn,
) {
	const userId = callerContext.user?.userId
	const org = callerContext.request?.org
	if (ranOn.kind !== 'context' || !userId || !org?.slug) return []
	const slug = org.slug
	return yield* Effect.gen(function* () {
		const { takeUndeliveredNotices, noticePayload } = yield* legacy(
			'import.executionContextNotices',
			() => import('#worker/execution-contexts/notices.ts'),
		)
		const notices = yield* legacy('takeUndeliveredNotices', () =>
			takeUndeliveredNotices(env.APP_DB, {
				userId,
				orgId: org.id,
				surface: 'execute',
				contextId: ranOn.id,
			}),
		)
		return notices.map((notice) =>
			noticePayload(
				notice,
				`${callerContext.baseUrl}${orgResourcePath(slug, 'execution-contexts', notice.contextId)}`,
			),
		)
	}).pipe(Effect.catchCause(() => Effect.succeed([])))
})
