import { isConsumer, recordOutputUse } from '#worker/jobs/output-use.ts'
import type { ExecuteRequestTrace } from '#worker/usage/execute-request-trace.ts'
import { proxyOrgHost, type OrgHostClient } from '../org-host/loader.ts'
import { assertWorkerModulesWasmAllowed } from '#worker/package-runtime/package-wasm-modules.ts'
import {
	kodyMcpServerOperationDispatchName,
	kodyMcpUnlistedToolDispatchName,
} from '#mcp/kody-mcp-unlisted-tool.ts'
import {
	isMcpHubOperationType,
	type McpServerOperation,
} from '#worker/mcp-client/hub-operations.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	createCloudCallTiming,
	timeCloudDispatch,
} from '#mcp/cloud-call-timing.ts'
import { createMcpClientHubClient } from '#worker/mcp-client/hub-client.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { executeModuleEntryFile } from '@kody-internal/shared/execute-module.ts'
import { packageRunRealtimeToolName } from '@kody-internal/shared/package-realtime-runtime-source.ts'
import { createPackageRunRealtimeTool } from '#worker/package-runtime/package-run-realtime.ts'
import { resolvePackageAppRunLocations } from '#worker/package-app-public-url.ts'
import {
	createPackageSecretRefKey,
	issuePackageSecretRef,
} from '#worker/secrets/package-secret-ref.ts'
import { buildSecretPlaceholder } from '#worker/secrets/placeholders.ts'
import { billedOrgIdOf } from '@kody-internal/shared/request-context.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import {
	resolveProvider,
	sanitizeToolName,
	type ExecuteResult,
	type ResolvedProvider,
	type ToolProvider,
} from '@cloudflare/codemode'
import { exports as workerExports } from 'cloudflare:workers'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type {
	Capability,
	CapabilityContext,
	CapabilityOpenApiPrincipal,
} from '#mcp/capabilities/types.ts'
import {
	createExecuteExecutor,
	createNamedExecutionError,
	executeBillingModules,
	type ClaimWorkerDay,
	type KodyExecuteResult,
} from '#mcp/executor.ts'
import {
	callerDisconnectedSandboxLog,
	callerDisconnectedSandboxMessage,
	createCallerDisconnectedExecutionError,
	isCallerDisconnectAbort,
} from '#worker/caller-disconnect.ts'
import { recordExecuteInterpretableEvent } from '#mcp/execute-interpretable.ts'
import {
	classifyExecuteFailure,
	recordExecuteFailure,
	type ExecuteStartEvidence,
} from '#mcp/execute-failure.ts'
import { executeWorkerIdMetadataKey } from '#worker/run-records/execute-attribution.ts'
import {
	classifyExecuteThinGlue,
	type ExecuteThinGlueClass,
} from '#worker/usage/execute-thin-glue.ts'
import {
	resolveDynamicWorkerDaySurface,
	resolveObservedRunSurface,
} from '#worker/usage/dynamic-worker-day-surface.ts'
import type { RawFetchHostSink } from '#mcp/raw-fetch-host-nudge.ts'
import { attestedPackageStamp } from '#worker/credentials/package-stamp.ts'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import {
	getSecretAuthorityScope,
	resolveSecretAuthorityPackageId,
} from '#worker/secrets/secret-authority.ts'
import {
	createExecutionSecretRedactor,
	trackSecretValueForms,
	type ExecutionSecretRedactor,
} from '#worker/secrets/execution-secret-redactor.ts'
import type { ConsoleObserver } from '#worker/run-records/build-output.ts'
import type { BuiltCapabilityRegistry } from '#mcp/capabilities/build-capability-registry.ts'
import {
	assertCallerCanAccessCapability,
	callerCanAccessCapability,
	resolveCallerFeatureFlags,
} from '#mcp/capabilities/access-control.ts'
import {
	getCapabilityRegistryForContext,
	findIndexedCapability,
	resolveProxyMcpTool,
} from '#mcp/capabilities/registry.ts'
import type {
	KodyMcpServerMetadata,
	KodyResolvedProvider,
} from '#mcp/kody-remote-types.ts'
import {
	createRuntimeHelperExtraProviders,
	createRuntimeHelperKodyToolSets,
	createRuntimeHelperPreludes,
	createRuntimeHelperRuntimePropertySource,
	createUnboundOptionalRuntimeHelperNames,
	type AdditionalKodyTools,
	type CredentialClientToolOptions,
	type EmailToolOptions,
	type PackageSecretToolOptions,
	type RunPackageEventTools,
	type PackageStorageToolOptions,
	type PackageWorkflowTools,
} from '#mcp/runtime-helper-manifest.ts'
import type { createRunPackageEventTools as createRunPackageEventToolsType } from '#worker/package-invocations/subscription-dispatch.ts'
import { newRunCredentialClientBinding } from '#worker/credentials/credential-client-handle.ts'
import { resolveCallerCredentialPackageId } from '#mcp/credential-client-tools.ts'
import {
	credentialCallMapToJson,
	type CredentialCallMap,
	type RunCredentialCallMap,
} from '#worker/credentials/credential-call-map.ts'
import {
	loadRunCredentialNeedEntries,
	validateCredentialCallMap,
} from '#worker/credentials/credential-client.ts'
import { hydrateKodyRuntimeModules } from '#worker/package-runtime/module-graph.ts'
import { buildExecuteModuleBundle } from '#worker/package-runtime/isolated-execute-bundle.ts'
import type { ExecutedPackage } from '#worker/credentials/reported-caller.ts'
import { createExecuteBundleTimeoutMessage } from '#mcp/execute-bundle-limit-messages.ts'
import { getRequestPermissions } from '#worker/authorization/authorize.ts'
import {
	buildComputedPackageImportCallBundle,
	maxComputedPackageImportDepth,
	resolveComputedPackageImportArtifact,
	throwComputedPackageImportFailure,
	type ComputedPackageImportTools,
} from '#worker/package-runtime/computed-package-import.ts'
import { kodyProviderEvaluateBindingName } from '#worker/kody-evaluate-bindings.ts'
import {
	collectLiteralImportSpecifiers,
	collectModuleImportNodes,
	getBarePackageNameFromSpecifier,
} from '#worker/package-runtime/import-specifiers.ts'
import {
	createUnboundRuntimeHelperMessage,
	findUnboundRuntimeHelperAccess,
} from '#worker/package-runtime/unbound-runtime-helpers.ts'
import {
	isTransientDurableObjectResetError,
	runWithTransientDurableObjectResetRetry,
} from '#worker/durable-object-reset-retry.ts'
import { isPreRunUsageDenial } from '#worker/entitlements/errors.ts'
import { evaluationHasHostMediatedSideEffects } from '#mcp/evaluation-side-effects.ts'
import { isTransientJobExecutionError } from '#worker/jobs/execution-safety.ts'
import {
	abandonRunRecord,
	beginRunRecord,
	ensureRunRecordStarted,
	finishRunRecord,
	updateRunningRunRecordMetadata,
} from '#worker/run-records/service.ts'
import type { ExecutionContextRunMetadata } from '#worker/execution-contexts/routing.ts'
import { sessionStub } from '#worker/execution-contexts/store.ts'
import { ecpLostAfterDeadlineMs } from '@kody-internal/shared/execution-context-protocol/index.ts'
import { backgroundExecutorTimeoutMs } from '#mcp/executor-budgets.ts'
import { workflowStepContextPendingMessage } from '#mcp/execution-timeout-next-step.ts'
import {
	type AutomationRouting,
	automationContextWaitMs,
	type ContextRunDeferral,
	runAutomationOnContext,
} from '#worker/execution-contexts/automation-execution.ts'
import type {
	RunRecordContext,
	RunRecordHandle,
	RunSurface,
} from '#worker/run-records/types.ts'
import { shouldRecordExecuteUsageForRun } from '#worker/usage/execute-usage-surface.ts'
import { createDynamicCallableWorkflow } from '#worker/package-runtime/package-workflows.ts'
import {
	findKodyRuntimeModulePath,
	iterateModuleSourceTexts,
} from '#worker/package-runtime/runtime-source-modules.ts'
import { createDynamicWorkerBillingId } from '#mcp/dynamic-worker-id.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
import { requestLineage } from '#worker/request-context/request-context.ts'
import {
	isDirectBundleDependency,
	type BundleArtifactDependency,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { collectPackageStorageGrantIds } from '#worker/package-runtime/package-storage-grants.ts'
import { describePreBindingIdentityError } from '#worker/package-runtime/pre-binding-artifact-repair.ts'
import {
	recordUsage,
	usageAttributionFieldsFromRequest,
	usageConnectionFieldsFromRequest,
	usageErrorNameFromUnknown,
} from '#worker/usage/record-usage.ts'
import { createPackageStaticCallMeterTools } from '#worker/usage/package-static-call-usage.ts'
import { recordAgentPackageConversationUses } from '#worker/usage/agent-package-conversation-uses.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import {
	formatMcpServerUnavailableMessage,
	getMcpServerStatus,
} from '#worker/mcp-client/status.ts'
import { mcpServerKodyName } from '#worker/mcp-client/mcp-domain-id.ts'
import { listEnabledMcpServerRefsCached } from '#worker/mcp-client/settings-service.ts'
import {
	reportExecutePhaseProgress,
	type McpReportProgress,
} from '#mcp/progress.ts'
import {
	firstCapabilityDispatchWarnTag,
	shouldWarnFirstCapabilityDispatch,
} from './first-capability-dispatch.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/**
 * Wall-clock budget for ad-hoc execute `prepareKodyGraphFiles` + esbuild
 * before sandbox start. Sandbox has its own ~90s host deadline; this bounds
 * the pre-run path so a hung dual heavy-export bundle (historically ~328s
 * MCP client abort with no run row) finishes as a recorded error instead.
 */
export const executeBundleTimeoutMs = 90_000

class ExecuteBundleTimeoutError extends Error {
	override name = 'ExecuteBundleTimeoutError'
	constructor(timeoutMs: number) {
		super(createExecuteBundleTimeoutMessage(timeoutMs))
	}
}

async function raceWithExecuteBundleDeadline<T>(
	work: () => Promise<T>,
	input: {
		timeoutMs: number
		signal?: AbortSignal
	},
): Promise<T> {
	const { timeoutMs, signal } = input
	if (signal?.aborted) {
		const reason = signal.reason
		if (reason instanceof Error) throw reason
		throw new DOMException(callerDisconnectedSandboxMessage, 'AbortError')
	}
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
		return await work()
	}
	let timeoutId: ReturnType<typeof setTimeout> | undefined
	let onAbort: (() => void) | undefined
	const timeoutPromise = new Promise<never>((_resolve, reject) => {
		timeoutId = setTimeout(() => {
			reject(new ExecuteBundleTimeoutError(timeoutMs))
		}, timeoutMs)
		if (!signal) return
		onAbort = () => {
			const reason = signal.reason
			if (reason instanceof Error) {
				reject(reason)
				return
			}
			reject(new DOMException(callerDisconnectedSandboxMessage, 'AbortError'))
		}
		signal.addEventListener('abort', onAbort, { once: true })
	})
	try {
		return await Promise.race([work(), timeoutPromise])
	} finally {
		if (timeoutId !== undefined) clearTimeout(timeoutId)
		if (signal && onAbort) {
			signal.removeEventListener('abort', onAbort)
		}
	}
}

type ExecuteServerTimingEntry = {
	name: string
	durationMs: number
}

type ObservedRunSurfaceOptions = {
	runRecord?: RunRecordContext | null
	runRecordHandle?: RunRecordHandle | null
	runSurface?: RunSurface | null
}

function observedRunSurface(
	options?: ObservedRunSurfaceOptions,
): RunSurface | null {
	return resolveObservedRunSurface({
		surface: options?.runRecord?.surface,
		handleSurface: options?.runRecordHandle?.context.surface,
		runSurface: options?.runSurface,
	})
}

async function scheduleAgentPackageConversationUses(
	env: Env,
	input: Parameters<typeof recordAgentPackageConversationUses>[1],
	waitUntil?: (promise: Promise<unknown>) => void,
) {
	const work = recordAgentPackageConversationUses(env, input)
	if (waitUntil) {
		waitUntil(work)
		return
	}
	await work
}

export type {
	PackageEventDispatchInput,
	PackageEventTools,
	RunPackageEventTools,
	PackageInvokeCheckResult,
	PackageInvokeContract,
	PackageInvokeInput,
	PackageInvokeNormalizedInput,
	PackageWorkflowTools,
} from '#mcp/runtime-helper-manifest.ts'

export type PackageContextOptions = {
	packageId: string
	kodyId: string
	sourceId?: string | null
} | null

export async function createAdHocExecuteSourceFiles(code: string) {
	const sourceFiles: Record<string, string> = {
		[executeModuleEntryFile]: code,
	}
	// Most execute modules have no imports. Avoid parsing those entirely so the
	// existing one-file fast path stays unchanged.
	if (!code.includes('import') && !code.includes(' from ')) return sourceFiles
	const packageNames = new Set<string>()
	for (const specifier of await collectLiteralImportSpecifiers(code)) {
		const packageName = getBarePackageNameFromSpecifier(specifier)
		if (packageName) packageNames.add(packageName)
	}
	if (packageNames.size === 0) return sourceFiles
	const dependencies = Object.fromEntries(
		[...packageNames]
			.sort((left, right) => left.localeCompare(right))
			.map((packageName) => [packageName, 'latest']),
	)
	sourceFiles['package.json'] = JSON.stringify({ dependencies })
	return sourceFiles
}

/** Once per isolate: sample the first kody.* capability RPC wall time. */
let firstCapabilityDispatchSampled = false

function isPackageSecretAvailabilityError(error: unknown) {
	return (
		error instanceof Error &&
		(error.message.startsWith('Secret "') ||
			error.message.startsWith('Package "'))
	)
}

function createPackageSecretTools(input: {
	env: Env
	callerContext: McpCallerContext
	runPackageId: string | null
	grantedPackageIds: ReadonlySet<string>
	/** Per-run key; when set, package-scoped get() returns an issued ref placeholder. */
	packageSecretRefKey?: string | null
}): PackageSecretToolOptions {
	const resolveAuthorityPackageId = (requestedPackageId?: string | null) => {
		// Stamp identity only. The executor peels the hidden capability field
		// into host ALS before this tool runs, so a second peel of args is
		// empty. Author-visible `packageId` is ignored so a granted
		// dependency id is not a steal primitive.
		const scope = getSecretAuthorityScope()
		const authorityPackageId = resolveSecretAuthorityPackageId({
			requestedPackageId: requestedPackageId ?? scope?.currentPackageId,
			grantedPackageIds: input.grantedPackageIds,
			runPackageId: input.runPackageId,
		})
		if (
			!authorityPackageId ||
			!input.grantedPackageIds.has(authorityPackageId)
		) {
			throw new Error(
				'Package secret access requires a matching server-side package runtime context.',
			)
		}
		return authorityPackageId
	}
	const resolveMount = (
		alias: string,
		requestedPackageId?: string | null,
		access?: 'presence' | 'value',
	) =>
		resolveCredential({
			env: input.env,
			orgId: requireMcpRequest(input.callerContext).org.id,
			actor: input.callerContext.request,
			packageStamp: attestedPackageStamp(
				resolveAuthorityPackageId(requestedPackageId),
			),
			baseUrl: input.callerContext.baseUrl,
			runContextPackageId: input.runPackageId,
			credential: {
				use: 'package-secret-mount',
				alias,
				callerContext: input.callerContext,
				...(access ? { access } : {}),
			},
		})
	return {
		runPackageId: input.runPackageId,
		get: async (alias: string, requestedPackageId?: string | null) => {
			const resolved = await resolveMount(alias, requestedPackageId)
			if (
				resolved.scope === 'package' &&
				input.packageSecretRefKey &&
				resolved.packageId
			) {
				const issued = await issuePackageSecretRef({
					refKey: input.packageSecretRefKey,
					packageId: resolved.packageId,
					alias: resolved.alias ?? alias,
				})
				return buildSecretPlaceholder({
					name: resolved.name,
					scope: 'package',
					ref: issued,
				})
			}
			return resolved.ref
		},
		has: async (alias: string, requestedPackageId?: string | null) => {
			try {
				await resolveMount(alias, requestedPackageId, 'presence')
				return true
			} catch (error) {
				if (isPackageSecretAvailabilityError(error)) {
					return false
				}
				throw error
			}
		},
	}
}

export function createWorkflowTools(input: {
	loopbackExports?: Cloudflare.Exports
	localExecuteHop?: true
	env: Env
	callerContext: McpCallerContext
	packageContext: PackageContextOptions
}): PackageWorkflowTools {
	const packageContext = input.packageContext
	return {
		create: async (body) => {
			const request = input.callerContext.request
			if (!input.callerContext.user || !request) {
				throw new Error('workflows.create requires an authenticated user.')
			}
			// Same owner as workflowRunList, runList, and package lookup. Branding
			// the person id here keyed workflows to an org that is not the
			// caller's when the signup personal org id differs from the person
			// id, or when the request acts in a team org.
			const userId = request.org.id
			return await createDynamicCallableWorkflow({
				...(input.localExecuteHop
					? {
							inspectWorkflowParams: async (params) => {
								const host = await proxyOrgHost(
									input.env.LOADER,
									userId,
									input.env.PLATFORM_HOST_EVENTS,
									input.loopbackExports,
								)
								return host?.inspectWorkflowParams(params)
							},
						}
					: {}),
				env: input.env,
				userId,
				userEmail: entitlementEmailForOwner(input.callerContext, userId),
				packageContext,
				body,
				lineage: requestLineage(request),
			})
		},
	}
}

export async function buildKodyFns(
	env: Env,
	callerContext: McpCallerContext,
	options?: {
		trackSecretInputValue?: (value: string) => void
		additionalTools?: AdditionalKodyTools
		packageStorageTools?: PackageStorageToolOptions
		packageSecretTools?: PackageSecretToolOptions
		credentialClientTools?: CredentialClientToolOptions
		emailTools?: EmailToolOptions
		workflowTools?: PackageWorkflowTools
		skipCapabilityRegistry?: boolean
		capabilityRegistry?: BuiltCapabilityRegistry
	},
) {
	return (await buildKodyToolContext(env, callerContext, options)).tools
}

export async function buildKodyToolContext(
	env: Env,
	callerContext: McpCallerContext,
	options?: {
		trackSecretInputValue?: (value: string) => void
		redactEarlierLogs?: () => Promise<void>
		additionalTools?: AdditionalKodyTools
		packageStorageTools?: PackageStorageToolOptions
		packageSecretTools?: PackageSecretToolOptions
		credentialClientTools?: CredentialClientToolOptions
		emailTools?: EmailToolOptions
		workflowTools?: PackageWorkflowTools
		packageEventTools?: RunPackageEventTools
		skipCapabilityRegistry?: boolean
		/**
		 * Fast path for a single non-MCP CapabilityProxy hop: resolves only this
		 * static capability without loading MCP server snapshots or wrapping the
		 * full registry.
		 */
		singleCapabilityName?: string
		proxyMcpTool?: { host: OrgHostClient; serverName: string; toolName: string }
		capabilityRegistry?: BuiltCapabilityRegistry
		reportProgress?: McpReportProgress
		buildWorkflowId?: string
		waitUntil?: (promise: Promise<unknown>) => void
		openApiPrincipal?: CapabilityOpenApiPrincipal
		localExecuteHop?: true
		localPackageStamp?: CapabilityContext['localPackageStamp']
		credentialClientBinding?: string
	},
): Promise<{
	tools: AdditionalKodyTools
	mcpServers: Array<KodyMcpServerMetadata>
	/** The remote tool name behind each `mcp:server:tool` capability. */
	mcpToolNames?: Record<string, string>
}> {
	let capabilityMap: Record<string, Capability>
	let mcpServers: Array<KodyMcpServerMetadata>
	if (options?.skipCapabilityRegistry) {
		capabilityMap = {}
		mcpServers = []
	} else if (options?.proxyMcpTool) {
		const userId = callerContext.request?.org.id
		if (!userId) throw new Error('An authenticated org is required.')
		const { capability, available } = await resolveProxyMcpTool({
			env,
			userId,
			...options.proxyMcpTool,
		})
		capabilityMap =
			capability && callerCanAccessCapability(callerContext, capability)
				? { [capability.name]: capability }
				: {}
		mcpServers = await buildKodyMcpServerMetadata({
			env,
			callerContext,
			capabilityMap,
		})
		const server = mcpServers.find(
			(entry) => entry.name === options.proxyMcpTool?.serverName,
		)
		if (server && !capability)
			server.capabilities = available.map((name) => ({
				name,
				dispatchName: sanitizeToolName(`mcp:${server.name}:${name}`),
			}))
	} else if (options?.singleCapabilityName) {
		const target = await findIndexedCapability(options.singleCapabilityName)
		if (target) {
			const featureFlags = target.featureFlag
				? await resolveCallerFeatureFlags(env, callerContext)
				: undefined
			capabilityMap = callerCanAccessCapability(
				callerContext,
				target,
				featureFlags,
			)
				? { [options.singleCapabilityName]: target }
				: {}
		} else {
			capabilityMap = {}
		}
		mcpServers = []
	} else {
		capabilityMap = options?.capabilityRegistry
			? options.capabilityRegistry.capabilityMap
			: (
					await getCapabilityRegistryForContext({
						env,
						callerContext,
					})
				).capabilityMap
		// Closed-world / registry-skipped runs have no kody.mcp capabilities.
		// Assembling server metadata still lists enabled servers and, on a hub
		// cache miss, drains connection events into package subscriptions.
		mcpServers = await buildKodyMcpServerMetadata({
			env,
			callerContext,
			capabilityMap,
		})
	}
	const additionalTools = options?.additionalTools ?? {}
	assertNoCapabilityCollisions(capabilityMap, additionalTools)
	const capabilityKodyTools = Object.fromEntries(
		Object.entries(capabilityMap).map(([capabilityName, capability]) => [
			capabilityName,
			async (args: unknown) => {
				// First capability RPC in a cold isolate often pays for lazy module
				// graphs behind handlers; log once so regressions stay visible.
				const shouldSampleFirstDispatch = !firstCapabilityDispatchSampled
				const dispatchStartedAtMs = shouldSampleFirstDispatch ? Date.now() : 0
				if (shouldSampleFirstDispatch) {
					firstCapabilityDispatchSampled = true
				}
				try {
					await assertCallerCanAccessCapability(callerContext, capability, {
						env,
					})
					const toolArgs = (args ?? {}) as Record<string, unknown>
					trackPersistedSecretInputValues(
						capabilityName,
						toolArgs,
						options?.trackSecretInputValue,
					)
					if (
						capabilityName === 'secretSet' ||
						capabilityName === 'secretSetMany'
					)
						await options?.redactEarlierLogs?.()
					return await timeCloudDispatch(() =>
						capability.handler(toolArgs, {
							env,
							callerContext,
							...(options?.buildWorkflowId
								? { buildWorkflowId: options.buildWorkflowId }
								: {}),
							...(options?.reportProgress
								? { reportProgress: options.reportProgress }
								: {}),
							...(options?.waitUntil ? { waitUntil: options.waitUntil } : {}),
							...(options?.openApiPrincipal
								? { openApiPrincipal: options.openApiPrincipal }
								: {}),
							...(options?.localExecuteHop ? { localExecuteHop: true } : {}),
							...(options?.localPackageStamp
								? { localPackageStamp: options.localPackageStamp }
								: {}),
							...(options?.credentialClientBinding
								? { credentialClientBinding: options.credentialClientBinding }
								: {}),
						}),
					)
				} finally {
					if (shouldSampleFirstDispatch) {
						const durationMs = Date.now() - dispatchStartedAtMs
						if (shouldWarnFirstCapabilityDispatch(durationMs)) {
							console.warn(firstCapabilityDispatchWarnTag, {
								capabilityName,
								durationMs,
							})
						}
					}
				}
			},
		]),
	) as AdditionalKodyTools
	if (options?.proxyMcpTool) return { tools: capabilityKodyTools, mcpServers }
	const runtimeHelperKodyToolSets = await createRuntimeHelperKodyToolSets({
		env,
		callerContext,
		capabilityMap,
		packageStorageTools: options?.packageStorageTools,
		packageSecretTools: options?.packageSecretTools,
		credentialClientTools: options?.credentialClientTools,
		emailTools: options?.emailTools,
		workflowTools: options?.workflowTools,
		packageEventTools: options?.packageEventTools,
	})
	for (const { tools } of runtimeHelperKodyToolSets) {
		assertNoCapabilityCollisions(capabilityMap, tools)
	}
	const runtimeHelperKodyTools = Object.assign(
		{},
		...runtimeHelperKodyToolSets.map(({ tools }) => tools),
	) as AdditionalKodyTools
	const tools: AdditionalKodyTools = {
		...capabilityKodyTools,
		...runtimeHelperKodyTools,
		...additionalTools,
	}
	type ToolContext = {
		tools: AdditionalKodyTools
		mcpServers: typeof mcpServers
		mcpToolNames?: Record<string, string>
	}
	const readMcpToolNames = () =>
		Object.fromEntries(
			Object.entries(capabilityMap).flatMap(([name, capability]) =>
				capability.mcpServer?.mcpToolName
					? [[name, capability.mcpServer.mcpToolName]]
					: [],
			),
		)
	// The sandbox keeps the list the run started with, so later calls to
	// a tool found by a refresh arrive here too. They reuse what it found.
	let latest: ToolContext = {
		tools,
		mcpServers,
		mcpToolNames: readMcpToolNames(),
	}
	// The saved tool list can be older than the server (it restarted
	// with new tools). Ask the server once before calling a tool unknown.
	const refreshLatest = async (serverName: string) => {
		const known = latest.mcpServers.find((entry) => entry.name === serverName)
		if (!known || !(await refreshMcpServerTools(env, callerContext, known))) {
			return false
		}
		latest = await buildKodyToolContext(env, callerContext, {
			...options,
			capabilityRegistry: undefined,
		})
		return true
	}
	if (mcpServers.length > 0 && !(kodyMcpUnlistedToolDispatchName in tools)) {
		// The tools map is keyed by capability name (`mcp:server:tool`), not
		// by the sanitized name the sandbox dispatches listed tools with.
		const findTool = (context: ToolContext, server: string, tool: string) =>
			context.mcpServers
				.find((entry) => entry.name === server)
				?.capabilities.some((entry) => entry.name === tool)
				? context.tools[`mcp:${server}:${tool}`]
				: undefined
		tools[kodyMcpUnlistedToolDispatchName] = async (args: unknown) => {
			const call = readUnlistedMcpToolCall(args)
			let tool = findTool(latest, call.server, call.tool)
			if (!tool && (await refreshLatest(call.server))) {
				tool = findTool(latest, call.server, call.tool)
			}
			if (!tool) {
				throw new McpCallerError(
					formatUnknownMcpToolMessage({
						server: call.server,
						tool: call.tool,
						available:
							latest.mcpServers
								.find((server) => server.name === call.server)
								?.capabilities.map((entry) => entry.name) ?? [],
					}),
				)
			}
			return await tool(call.args)
		}
	}
	if (mcpServers.length > 0 && !(kodyMcpServerOperationDispatchName in tools)) {
		tools[kodyMcpServerOperationDispatchName] = async (args: unknown) => {
			const call = readMcpServerOperationCall(args)
			const server = mcpServers.find((entry) => entry.name === call.server)
			if (!server) {
				throw new McpCallerError(`Unknown MCP server "${call.server}".`)
			}
			let operation = call.operation
			if (operation.type === 'tools.call') {
				// The sandbox knows the tool by its slugged name only.
				const slug = (operation as { tool?: unknown }).tool
				const key = `mcp:${server.name}:${String(slug)}`
				let toolName =
					typeof slug === 'string' ? latest.mcpToolNames?.[key] : undefined
				// An answer to a tool found mid-run names a tool this run's
				// first list did not have.
				if (!toolName && typeof slug === 'string') {
					if (await refreshLatest(server.name)) {
						toolName = latest.mcpToolNames?.[key]
					}
				}
				if (!toolName) {
					throw new McpCallerError(
						formatUnknownMcpToolMessage({
							server: server.name,
							tool: String(slug),
							available: server.capabilities.map((entry) => entry.name),
						}),
					)
				}
				const args = (operation as { args?: unknown }).args
				operation = {
					type: 'tools.call',
					toolName,
					args:
						args && typeof args === 'object' && !Array.isArray(args)
							? (args as Record<string, unknown>)
							: {},
					resume: operation.resume,
					responses: operation.responses,
				}
			}
			const { runMcpServerOperation } =
				await import('#mcp/capabilities/mcp-server/index.ts')
			return await runMcpServerOperation(
				{
					env,
					callerContext,
					...(options?.waitUntil ? { waitUntil: options.waitUntil } : {}),
					...(options?.localPackageStamp
						? { localPackageStamp: options.localPackageStamp }
						: {}),
				},
				{ serverId: server.serverId, name: server.name },
				operation,
			)
		}
	}
	return { tools, mcpServers, mcpToolNames: readMcpToolNames() }
}

function readMcpServerOperationCall(args: unknown) {
	const record =
		args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
	const operation = record.operation as { type?: unknown } | null | undefined
	if (
		typeof record.server !== 'string' ||
		!operation ||
		typeof operation !== 'object' ||
		(operation.type !== 'tools.call' && !isMcpHubOperationType(operation.type))
	) {
		throw new McpCallerError(
			`${kodyMcpServerOperationDispatchName} needs { server, operation }. Use kody.mcp.SERVER.$tools, $prompts, $resources, $changes, $tasks or $events instead.`,
		)
	}
	return {
		server: record.server,
		operation: operation as McpServerOperation,
	}
}

function formatUnknownMcpToolMessage(input: {
	server: string
	tool: string
	available: ReadonlyArray<string>
}) {
	const names =
		input.available.length > 0
			? input.available.map((name) => JSON.stringify(name)).join(', ')
			: 'none'
	return `Unknown MCP tool "${input.tool}" for MCP server "${input.server}". Available capabilities: ${names}.`
}

function readUnlistedMcpToolCall(args: unknown) {
	const record =
		args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
	if (typeof record.server !== 'string' || typeof record.tool !== 'string') {
		throw new McpCallerError(
			`${kodyMcpUnlistedToolDispatchName} needs { server, tool, args }. Call the tool as kody.mcp.SERVER.$tools.TOOL(args) instead.`,
		)
	}
	return { server: record.server, tool: record.tool, args: record.args }
}

/**
 * Re-reads one MCP server's tool list from the server. False when the
 * server could not be asked, so the caller keeps the list it had.
 */
async function refreshMcpServerTools(
	env: Env,
	callerContext: McpCallerContext,
	server: KodyMcpServerMetadata,
) {
	const userId = callerContext.request?.org.id ?? null
	if (!userId || !server.status.connected) return false
	try {
		const result = await createMcpClientHubClient({
			env,
			userId,
		}).refreshServer({ serverId: server.serverId })
		return result.state === 'ready'
	} catch (error) {
		reportHandledError('mcp.unknown_tool_refresh', error)
		return false
	}
}

function assertNoCapabilityCollisions(
	capabilityMap: Record<string, unknown>,
	tools: AdditionalKodyTools,
) {
	for (const name of Object.keys(tools)) {
		if (capabilityMap[name]) {
			throw new Error(`Kody helper "${name}" collides with a capability.`)
		}
	}
}

async function buildKodyMcpServerMetadata(input: {
	env: Env
	callerContext: McpCallerContext
	capabilityMap: Record<string, Capability>
}): Promise<Array<KodyMcpServerMetadata>> {
	const userId = input.callerContext.request?.org.id ?? null
	const servers = new Map<string, KodyMcpServerMetadata>()

	if (userId) {
		// Per-org 30s cache: runtime metadata assembly runs on every execute /
		// package invocation, so this must not cost a D1 read per call.
		// List every enabled server (including package-locked). Call-time
		// assertCanUseMcpServer + stamp ALS deny execute / unapproved packages;
		// filtering here would make package-via-execute throw Unknown MCP server.
		const refs = await listEnabledMcpServerRefsCached({
			env: input.env,
			userId,
		}).catch((error: unknown) => {
			// Degrade to "no MCP servers" but leave a trail: silently losing
			// kody.mcp[...] accessors is very hard to debug otherwise.
			console.warn('mcp-server-refs-load-failed', error)
			return []
		})
		for (const ref of refs) {
			const name = mcpServerKodyName(ref)
			const status = await getMcpServerStatus({
				env: input.env,
				userId,
				ref,
			})
			servers.set(name, {
				name,
				serverId: ref.serverId,
				status: {
					state: status.state,
					connected: status.ready,
					toolCount: status.toolCount,
					message: status.message,
					unavailableMessage: formatMcpServerUnavailableMessage(status),
				},
				capabilities: [],
			})
		}
	}

	for (const capability of Object.values(input.capabilityMap)) {
		if (capability.source !== 'mcp-server') continue
		const mcpServer = capability.mcpServer
		if (!mcpServer) continue
		const existing =
			servers.get(mcpServer.kodyName) ??
			({
				name: mcpServer.kodyName,
				serverId: mcpServer.serverId,
				status: {
					state: 'ready',
					connected: true,
					toolCount: 0,
					message: `The MCP server "${mcpServer.serverName}" is connected.`,
					unavailableMessage: `The MCP server "${mcpServer.serverName}" is connected.`,
				},
				capabilities: [],
			} satisfies KodyMcpServerMetadata)
		existing.capabilities.push({
			name: mcpServer.toolName,
			dispatchName: sanitizeToolName(capability.name),
		})
		existing.capabilities.sort((a, b) => a.name.localeCompare(b.name, 'en'))
		existing.status.toolCount = Math.max(
			existing.status.toolCount,
			existing.capabilities.length,
		)
		servers.set(mcpServer.kodyName, existing)
	}

	return [...servers.values()].sort((a, b) =>
		a.name.localeCompare(b.name, 'en'),
	)
}

async function buildKodyProvider(
	env: Env,
	callerContext: McpCallerContext,
	options?: {
		trackSecretInputValue?: (value: string) => void
		redactEarlierLogs?: () => Promise<void>
		additionalTools?: AdditionalKodyTools
		packageStorageTools?: PackageStorageToolOptions
		packageSecretTools?: PackageSecretToolOptions
		credentialClientTools?: CredentialClientToolOptions
		emailTools?: EmailToolOptions
		workflowTools?: PackageWorkflowTools
		packageEventTools?: RunPackageEventTools
		skipCapabilityRegistry?: boolean
		capabilityRegistry?: BuiltCapabilityRegistry
		reportProgress?: McpReportProgress
		buildWorkflowId?: string
		waitUntil?: (promise: Promise<unknown>) => void
		credentialClientBinding?: string
	},
): Promise<ResolvedProvider> {
	const { tools, mcpServers } = await buildKodyToolContext(
		env,
		callerContext,
		options,
	)
	const provider: ToolProvider = {
		name: 'kody',
		tools: Object.fromEntries(
			Object.entries(tools).map(([name, execute]) => [
				name,
				{
					execute,
				},
			]),
		),
	}
	return Object.assign(resolveProvider(provider), {
		kodyMcpServers: mcpServers,
	}) satisfies KodyResolvedProvider
}

type ExecuteBundle = {
	mainModule: string
	modules: WorkerLoaderModules
	reportedCallerModules?: Record<string, ExecutedPackage>
	/**
	 * Bundle dependency metadata recorded at build time (static
	 * `kody:@scope/package` imports). Used as provenance for
	 * `packageStorage()` grants; omit it and only the run's own package
	 * context is granted.
	 */
	dependencies?: Array<BundleArtifactDependency>
	/**
	 * Marker stamped on post-GHSA lexical-binding publishes. Passed through
	 * so identity-error rewriting can tell a current artifact from a
	 * pre-binding one that needs a republish hint.
	 */
	packageBindingRewrite?: number
}

export type PreparedExecuteTaskModule = {
	bundle: ExecuteBundle
	wrapped: string
	billingWorkerId: string
	dynamicDependencyPackageIds: Array<string>
	reportedCallerModules?: Record<string, ExecutedPackage>
}

type ExecuteTaskModuleMode =
	| {
			prepare: (
				artifact: PreparedExecuteTaskModule | null,
				attribution: Parameters<ClaimWorkerDay>[1],
			) => void
	  }
	| { prepared: PreparedExecuteTaskModule; workerDayCreated: boolean }

async function mayResolveComputedKodyImports(modules: WorkerLoaderModules) {
	const computedImportBridge =
		/\b__kody(?:DynamicImportGuard|ComputedPackageImport)\w*\b/
	for (const [filePath, source] of iterateModuleSourceTexts(
		executeBillingModules(modules),
	)) {
		if (computedImportBridge.test(source)) return true
		const imports = await collectModuleImportNodes(source, { filePath })
		if (
			imports.parseError ||
			imports.dynamicImportExpressions.some(
				(node) => node.literalSpecifier === null,
			)
		)
			return true
	}
	return false
}

export async function runModuleWithRegistry(
	env: Env,
	callerContext: McpCallerContext,
	code: string,
	params?: Record<string, unknown>,
	options?: {
		executorExports?: typeof workerExports
		/** Only for Kody-authored orchestration running in the sandbox. */
		platformCode?: boolean
		additionalTools?: AdditionalKodyTools
		packageContext?: PackageContextOptions
		emailTools?: EmailToolOptions
		workflowTools?: PackageWorkflowTools
		executorTimeoutMs?: number | null
		signal?: AbortSignal
		/** Nested package invocation depth of this run (event chains). */
		packageInvokeDepth?: number
		capabilityRegistry?: BuiltCapabilityRegistry
		rawFetchHostSink?: RawFetchHostSink
		/** Capped unique-worker-day claim for the top-level hosted execute worker. */
		claimWorkerDay?: ClaimWorkerDay
		startEvidence?: ExecuteStartEvidence
		executeTrace?: ExecuteRequestTrace
		/**
		 * When set (MCP public `execute` tool), static/dynamic `kody:@…`
		 * package deps are credited toward agent-facing package popularity.
		 */
		conversationId?: string | null
		runRecord?: RunRecordContext | null
		runRecordHandle?: RunRecordHandle | null
		/** Workflow step run whose external writes are counted. */
		workflowStepRunId?: string | null
		/**
		 * Observed run surface when this call does not own a run record
		 * (keyed package invocations, inline workflows). Used for UWD and
		 * execute-usage attribution; does not begin or finish a record.
		 */
		runSurface?: RunSurface | null
		/**
		 * When set, post-terminal run-record side effects are scheduled on this
		 * callback (typically `ctx.waitUntil`). The terminal Durable Object write
		 * itself is always awaited so a completed invocation is not stranded as
		 * `running`.
		 */
		waitUntil?: (promise: Promise<unknown>) => void
		/**
		 * Optional MCP progress reporter (from `_meta.progressToken`). Emits
		 * human-friendly phase messages aligned with `serverTiming` names.
		 */
		reportProgress?: McpReportProgress
		buildWorkflowId?: string
		onConsole?: ConsoleObserver
		credentialCallMap?: RunCredentialCallMap | null
		taskModule?: ExecuteTaskModuleMode
	},
): Promise<
	KodyExecuteResult & {
		runId?: string
		serverTiming?: Array<{ name: string; durationMs: number }>
		/** The host error behind `error` when a capability threw it unchanged. */
		capabilityError?: Error
	}
> {
	const actorUserId = callerContext.user?.userId ?? ''
	const packageOwnerUserId = callerContext.request?.org.id ?? null
	const serverTiming: Array<{ name: string; durationMs: number }> = []
	const reportProgress = options?.reportProgress
	const isAdHocExecute = shouldRecordExecuteUsageForRun({
		surface: observedRunSurface(options),
		hasPackageContext: Boolean(options?.packageContext),
	})
	// Begin (or reuse a keyed claim) before bundling so a hung/timeout
	// prepare+esbuild path still leaves a visible run row. Previously
	// begin lived only inside runBundledModuleWithRegistry — after bundle —
	// so dual heavy-export hangs produced MCP client aborts with no Activity.
	const runRecordHandle =
		options?.runRecordHandle ??
		beginRunRecord({
			env,
			userId: packageOwnerUserId,
			context: options?.runRecord ?? null,
			request: callerContext.request,
			waitUntil: options?.waitUntil,
		})
	let enteredBundledRun = false
	try {
		options?.executeTrace?.phase('classify')
		const executeShape = isAdHocExecute
			? await classifyExecuteThinGlue(code)
			: null
		if (isAdHocExecute && !options?.packageContext) {
			await recordExecuteInterpretableEvent(env, { source: code })
		}
		options?.executeTrace?.phase('bundle')
		await reportExecutePhaseProgress(
			reportProgress,
			'bundle',
			options?.buildWorkflowId,
		)
		const bundleStartedAtMs = Date.now()
		const taskModule = options?.taskModule
		const bundled =
			taskModule && 'prepared' in taskModule
				? taskModule.prepared.bundle
				: await raceWithExecuteBundleDeadline(
						async () =>
							await buildExecuteModuleBundle({
								env,
								baseUrl: callerContext.baseUrl,
								userId: packageOwnerUserId,
								code,
								sourceFiles: await createAdHocExecuteSourceFiles(code),
								// Only a caller that bound request permissions gets them
								// rebound in the build isolate.
								request: getRequestPermissions() ? callerContext.request : null,
							}),
						{
							timeoutMs: executeBundleTimeoutMs,
							signal: options?.signal,
						},
					)
		serverTiming.push({
			name: 'bundle',
			durationMs: Date.now() - bundleStartedAtMs,
		})
		const conversationId = options?.conversationId?.trim()
		if (conversationId && actorUserId) {
			const packageIds = (bundled.dependencies ?? [])
				.filter(isDirectBundleDependency)
				.map((dependency) => dependency.packageId)
				.filter((packageId): packageId is string => Boolean(packageId))
			if (packageIds.length > 0) {
				await scheduleAgentPackageConversationUses(
					env,
					{
						userId: actorUserId,
						packageIds,
						conversationId,
					},
					options?.waitUntil,
				)
			}
		}
		const runStartedAtMs = Date.now()
		enteredBundledRun = true
		const result = await runBundledModuleWithRegistry(
			env,
			callerContext,
			{
				mainModule: bundled.mainModule,
				modules: bundled.modules,
				dependencies: bundled.dependencies,
				reportedCallerModules: bundled.reportedCallerModules,
			},
			params,
			{
				...options,
				executeShape,
				runRecordHandle,
				packageContext: options?.packageContext ?? null,
				workflowTools:
					options?.workflowTools ??
					createWorkflowTools({
						env,
						callerContext,
						packageContext: options?.packageContext ?? null,
					}),
				conversationId: options?.conversationId ?? null,
				reportProgress,
				waitUntil: options?.waitUntil,
			},
		)
		// Sub-phases (hydrate → provider-assembly → sandbox) report inside the
		// bundled run so progress stays monotonic. `run` is only the enclosing
		// serverTiming wall-clock span, not a client progress step.
		serverTiming.push(...(result.serverTiming ?? []), {
			name: 'run',
			durationMs: Date.now() - runStartedAtMs,
		})
		return { ...result, serverTiming }
	} catch (error) {
		if (runRecordHandle && !enteredBundledRun) {
			const disconnect =
				options?.signal &&
				isCallerDisconnectAbort(options.signal) &&
				!(error instanceof ExecuteBundleTimeoutError)
			const recordedError = disconnect
				? createCallerDisconnectedExecutionError()
				: error
			if (options?.startEvidence) {
				recordExecuteFailure(
					runRecordHandle,
					classifyExecuteFailure(
						options.startEvidence.started,
						recordedError,
						true,
					),
				)
			}
			await finishRunRecord({
				env,
				onPersisted: options?.executeTrace?.recorded,
				handle: runRecordHandle,
				status: 'error',
				error: recordedError,
			})
			return {
				result: undefined,
				error: getErrorMessage(recordedError),
				logs: [],
				...(runRecordHandle.persistence === 'eager'
					? { runId: runRecordHandle.id }
					: {}),
				serverTiming,
			}
		}
		throw error
	}
}

/**
 * Provenance grant set for one bundled run, from bundler/host controlled
 * metadata only: the run's own package context, the saved packages recorded
 * in the bundle's static dependency metadata, and the published artifacts
 * installed for literal dynamic package imports during hydration.
 * `packageStorage()` and stamp-aligned secret authority both use this set.
 * Sandbox-supplied strings never extend it, which is what keeps a malicious
 * module from claiming another installed package's bucket or secret grants.
 */
/**
 * Package events for a run: one dispatch path for every surface that runs
 * package code (`createRunPackageEventTools`). Loaded on first emit to keep
 * the registry -> package-invocations import out of startup.
 */
function createLazyRunPackageEventTools(
	input: Parameters<typeof createRunPackageEventToolsType>[0],
): RunPackageEventTools {
	return {
		dispatch: async (rawInput, emittingPackageId) => {
			const { createRunPackageEventTools } =
				await import('#worker/package-invocations/service.ts')
			return await createRunPackageEventTools(input).dispatch(
				rawInput,
				emittingPackageId,
			)
		},
	}
}

/**
 * Hosted credential client options. The calling package decides declared
 * use and bound Keys (GHSA-5fv3): the bound dispatcher's stamp, or the run
 * package for unbound calls; naming another id is denied. Stored mappings
 * and creation links come from the host-computed entries (ADR 0068
 * amendment 2026-10-27), never from arguments.
 */
export function createRunCredentialClientToolOptions(input: {
	env: Env
	callerContext: McpCallerContext
	binding: string
	runPackageId: string | null
	entryPackageIds: ReadonlyArray<string>
	callMap: CredentialCallMap | null
	waitUntil?: (promise: Promise<unknown>) => void
}): CredentialClientToolOptions | undefined {
	if (!input.callerContext.user?.userId) return undefined
	let runNeedEntries: ReturnType<typeof loadRunCredentialNeedEntries> | null =
		null
	const loadRunNeedEntries = () => {
		const request = input.callerContext.request
		if (!request) return null
		runNeedEntries ??= loadRunCredentialNeedEntries({
			env: input.env,
			orgId: request.org.id,
			packageIds: input.entryPackageIds,
			request,
		})
		return runNeedEntries
	}
	return {
		binding: input.binding,
		resolvePackageId: async (requested) =>
			resolveCallerCredentialPackageId({
				requested,
				callerPackageId:
					getSecretAuthorityScope()?.currentPackageId?.trim() ||
					input.runPackageId,
			}),
		callMap: input.callMap,
		runNeeds: async () => (await loadRunNeedEntries())?.needs ?? new Map(),
		runEntries: async () => (await loadRunNeedEntries())?.entries ?? null,
		waitUntil: input.waitUntil,
	}
}

/**
 * The packages whose needs closures pin a run's credential needs, in
 * precedence order. A run's own package's static imports are pinned by its
 * closure, so they are not entries; ad hoc code has no closure, so its direct
 * imports are. A computed import's callee pins its own imports. Literal
 * dynamic imports are never in a closure, so each is its own entry.
 */
export function credentialNeedsEntryPackageIds(input: {
	packageContext: PackageContextOptions
	computedImportCalleePackageId: string | null
	dependencies: Array<BundleArtifactDependency>
	dynamicDependencyPackageIds: Array<string>
}): Array<string> {
	const contextPackageId = input.packageContext?.packageId ?? null
	const staticEntries = input.computedImportCalleePackageId
		? [input.computedImportCalleePackageId]
		: contextPackageId
			? []
			: input.dependencies
					.filter(isDirectBundleDependency)
					.map((dependency) => dependency.packageId)
					.filter((packageId): packageId is string => Boolean(packageId))
	return [
		...new Set([
			...(contextPackageId ? [contextPackageId] : []),
			...staticEntries,
			...input.dynamicDependencyPackageIds,
		]),
	]
}

/**
 * Host tools for computed `import(specifier)` of caller-owned `kody:@`
 * names. Nested evaluate uses library-load semantics: caller's
 * `packageContext`, callee stamp grants via the importable-module artifact.
 */
function createComputedPackageImportTools(input: {
	env: Env
	baseUrl: string
	callerContext: McpCallerContext
	packageContext: PackageContextOptions
	packageInvokeDepth?: number
	emailTools?: EmailToolOptions
	workflowTools?: PackageWorkflowTools
	additionalTools?: AdditionalKodyTools
	skipCapabilityRegistry?: boolean
	capabilityRegistry?: BuiltCapabilityRegistry
	waitUntil?: (promise: Promise<unknown>) => void
	signal?: AbortSignal
	/** Preserve outer execute timeout policy on nested library loads. */
	executorTimeoutMs?: number | null
	workflowStepRunId?: string | null
	computedImportDepth?: number
	/**
	 * Agent conversation id from the outer MCP execute. Records the resolved
	 * callee package id for popularity; nested evaluate does not re-attribute
	 * the callee's own transitive deps.
	 */
	conversationId?: string | null
	/** The caller's credential picks, which nested library loads keep. */
	credentialCallMap?: CredentialCallMap | null
}): ComputedPackageImportTools {
	const computedImportDepth = input.computedImportDepth ?? 0
	return {
		async callDefault(rawInput) {
			const specifier =
				typeof rawInput?.specifier === 'string' ? rawInput.specifier.trim() : ''
			if (!specifier) {
				throw new Error(
					'Computed kody:@ import requires a non-empty specifier string.',
				)
			}
			const actorUserId = input.callerContext.user?.userId
			const packageOwnerUserId = input.callerContext.request?.org.id ?? null
			if (!packageOwnerUserId) {
				throw new Error(
					'Dynamic kody:@ package import requires an authenticated runtime. Use a static import (import fn from "kody:@scope/package/export") when the package name is known at write time.',
				)
			}
			if (computedImportDepth >= maxComputedPackageImportDepth) {
				throw new Error(
					`Computed kody:@ import exceeded the maximum nested depth (${maxComputedPackageImportDepth}).`,
				)
			}
			const artifact = await resolveComputedPackageImportArtifact({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: packageOwnerUserId,
				specifier,
			})
			const conversationId = input.conversationId?.trim()
			const calleePackageId = artifact.packageContext?.packageId?.trim()
			if (calleePackageId && isConsumer(input.callerContext.request))
				await recordOutputUse(input.env, calleePackageId)
			if (conversationId && actorUserId && calleePackageId) {
				await scheduleAgentPackageConversationUses(
					input.env,
					{
						userId: actorUserId,
						packageIds: [calleePackageId],
						conversationId,
					},
					input.waitUntil,
				)
			}
			const callBundle = buildComputedPackageImportCallBundle({
				artifact,
				specifier,
			})
			const nestedTools = createComputedPackageImportTools({
				...input,
				computedImportDepth: computedImportDepth + 1,
			})
			const result = await runBundledModuleWithRegistry(
				input.env,
				input.callerContext,
				{
					mainModule: callBundle.mainModule,
					modules: callBundle.modules,
					reportedCallerModules: callBundle.reportedCallerModules,
					dependencies: callBundle.dependencies,
					...(callBundle.packageBindingRewrite === undefined
						? {}
						: {
								packageBindingRewrite: callBundle.packageBindingRewrite,
							}),
				},
				rawInput.params,
				{
					packageContext: input.packageContext,
					packageInvokeDepth: input.packageInvokeDepth,
					emailTools: input.emailTools,
					workflowTools: input.workflowTools,
					additionalTools: input.additionalTools,
					skipCapabilityRegistry: input.skipCapabilityRegistry,
					capabilityRegistry: input.capabilityRegistry,
					waitUntil: input.waitUntil,
					executorTimeoutMs: input.executorTimeoutMs,
					signal: input.signal,
					workflowStepRunId: input.workflowStepRunId ?? null,
					computedImportDepth: computedImportDepth + 1,
					computedPackageImportTools: nestedTools,
					credentialCallMap: input.credentialCallMap
						? { map: input.credentialCallMap, strict: false, checked: true }
						: null,
					computedImportCalleePackageId: calleePackageId ?? null,
					// Library load is not enter-as-package: do not attribute a
					// package_export usage event to the caller's package id.
					skipPackageExportUsage: true,
					// Nested evaluate is not a second MCP execute call.
					skipExecuteUsage: true,
				},
			)
			if (result.error) {
				throwComputedPackageImportFailure({
					specifier,
					error: result.error,
				})
			}
			return result.result
		},
	}
}

export async function runBundledModuleWithRegistry(
	env: Env,
	callerContext: McpCallerContext,
	bundle: ExecuteBundle,
	params?: Record<string, unknown>,
	options?: {
		executorExports?: typeof workerExports
		/** Only for Kody-authored orchestration running in the sandbox. */
		platformCode?: boolean
		additionalTools?: AdditionalKodyTools
		packageContext?: PackageContextOptions
		packageRealtime?: boolean
		emailTools?: EmailToolOptions
		workflowTools?: PackageWorkflowTools
		/**
		 * Nested package invocation depth of this run. Package events emitted
		 * here carry it so event chains stay bounded.
		 */
		packageInvokeDepth?: number
		/**
		 * Host bridge for computed `import(specifier)` of caller-owned
		 * `kody:@` names. When omitted on an authenticated run, a default
		 * bridge is created.
		 */
		computedPackageImportTools?: ComputedPackageImportTools
		/** Nested depth for computed import library loads. */
		computedImportDepth?: number
		/**
		 * Skip `package_export` usage attribution for this evaluate. Used by
		 * computed-import library loads so the caller's package id is not
		 * billed as if its own export ran.
		 */
		skipPackageExportUsage?: boolean
		/**
		 * Skip `execute` usage metering for this evaluate. Used by computed
		 * import library loads so nested default calls do not inflate the
		 * outer MCP execute call metric.
		 */
		skipExecuteUsage?: boolean
		skipCapabilityRegistry?: boolean
		executorTimeoutMs?: number | null
		signal?: AbortSignal
		runRecord?: RunRecordContext | null
		/**
		 * Pre-claimed handle from {@link claimRunRecord} (keyed execute). When
		 * set, begin is skipped so the running row already owns the key.
		 */
		runRecordHandle?: RunRecordHandle | null
		/** Workflow step run whose external writes are counted. */
		workflowStepRunId?: string | null
		/**
		 * Observed run surface when this call does not own a run record
		 * (keyed package invocations, inline workflows). Used for UWD and
		 * execute-usage attribution; does not begin or finish a record.
		 */
		runSurface?: RunSurface | null
		capabilityRegistry?: BuiltCapabilityRegistry
		rawFetchHostSink?: RawFetchHostSink
		conversationId?: string | null
		/**
		 * When set, post-terminal run-record side effects are scheduled on this
		 * callback (typically `ctx.waitUntil`). The terminal Durable Object write
		 * itself is always awaited.
		 */
		waitUntil?: (promise: Promise<unknown>) => void
		reportProgress?: McpReportProgress
		buildWorkflowId?: string
		onConsole?: ConsoleObserver
		/**
		 * Host-side thin/glue class for ad-hoc execute. Set by
		 * `runModuleWithRegistry` from the caller-authored source string.
		 */
		executeShape?: ExecuteThinGlueClass | null
		claimWorkerDay?: ClaimWorkerDay
		startEvidence?: ExecuteStartEvidence
		executeTrace?: ExecuteRequestTrace
		credentialCallMap?: RunCredentialCallMap | null
		taskModule?: ExecuteTaskModuleMode
		/** The package a computed-import library load runs. */
		computedImportCalleePackageId?: string | null
		/**
		 * The automation's execution-context setting. Routed before the hosted
		 * sandbox; a context run never reaches it.
		 */
		executionRouting?: AutomationRouting | null
		/** Revalidate restricted event access at every payload handoff. */
		assertCanDispatch?: () => Promise<void>
		/**
		 * Looks up a declared automation's setting when the run has an actor.
		 */
		resolveExecutionRouting?: (() => Promise<AutomationRouting | null>) | null
	},
): Promise<
	KodyExecuteResult & {
		runId?: string
		serverTiming?: Array<ExecuteServerTimingEntry>
		executionContext?: ContextRunDeferral
		executionContextMetadata?: ExecutionContextRunMetadata
		/** The host error behind `error` when a capability threw it unchanged. */
		capabilityError?: Error
	}
> {
	const runServerTiming: Array<ExecuteServerTimingEntry> = []
	const secretRedactor = createExecutionSecretRedactor()
	const reportProgress = options?.reportProgress
	const normalizedStorageContext = normalizeStorageContext(
		callerContext.storageContext ?? null,
	)
	const runRecordContext = options?.runRecord
		? {
				...options.runRecord,
				storageId:
					options.runRecord.storageId ??
					normalizedStorageContext?.storageId ??
					null,
			}
		: null
	const waitUntil = options?.waitUntil
	const runRecordHandle =
		options?.runRecordHandle ??
		beginRunRecord({
			env,
			userId: callerContext.request?.org.id ?? null,
			context: runRecordContext,
			request: callerContext.request,
			waitUntil,
		})
	let runRecordFinished = false
	const callerOwnsScheduledJobRun =
		options?.runRecordHandle != null &&
		options.runRecordHandle.context.metadata?.trigger !== 'manual' &&
		(options.runRecord?.surface === 'job' ||
			options.runRecordHandle.context.surface === 'job')
	let exposeRunId = runRecordHandle?.persistence === 'eager'
	let capturedLogs: Array<string> | undefined
	const startEvidence = options?.startEvidence
	let preparingArtifact = false
	// The metering span covers the whole bundled run (module hydration,
	// provider assembly, and sandbox execution) so pre-executor failures are
	// still counted as failed package runs.
	const usageStartedAtMs = Date.now()
	let cloudCallTiming: ReturnType<typeof createCloudCallTiming> | undefined
	let usageRecorded = false
	async function recordPackageExportUsage(
		outcome: 'success' | 'error',
		error?: unknown,
	) {
		if (usageRecorded) return
		usageRecorded = true
		if (options?.skipPackageExportUsage) return
		const userId = callerContext.request?.org.id ?? null
		if (!options?.packageContext || !userId) return
		if (isConsumer(callerContext.request))
			await recordOutputUse(env, options.packageContext.packageId)
		const errorName =
			outcome === 'error' ? usageErrorNameFromUnknown(error) : ''
		await recordUsage(env, {
			userId: billedOrgIdOf(callerContext.request, userId),
			eventType: 'package_export',
			entityId: options.packageContext.packageId,
			durationMs: Date.now() - usageStartedAtMs,
			outcome,
			...(errorName ? { errorName } : {}),
			...usageAttributionFieldsFromRequest(callerContext.request),
		})
	}
	async function finishObservedRun(input: {
		status: 'success' | 'error'
		logs?: Array<string>
		error?: unknown
		classificationError?: unknown
		result?: unknown
	}) {
		if (input.status === 'error') {
			exposeRunId = Boolean(runRecordHandle)
			if (startEvidence) {
				recordExecuteFailure(
					runRecordHandle,
					classifyExecuteFailure(
						startEvidence.started,
						input.classificationError ?? input.error,
						preparingArtifact,
					),
				)
			}
		}
		if (runRecordHandle && cloudCallTiming) {
			runRecordHandle.context.metadata = {
				...runRecordHandle.context.metadata,
				cloudCalls: cloudCallTiming.summary(
					runServerTiming.find(({ name }) => name === 'sandbox')?.durationMs,
				),
			}
		}
		await finishRunRecord({
			env,
			onPersisted: options?.executeTrace?.recorded,
			handle: runRecordHandle,
			status: input.status,
			logs: input.logs,
			error: input.error,
			result: input.result,
			waitUntil,
			onlyIfRunning: Boolean(
				options?.taskModule && 'prepared' in options.taskModule,
			),
		})
		runRecordFinished = true
	}
	/**
	 * A caller that pre-claimed the run record finishes or releases it:
	 * the job scheduler retries transient failures, and keyed execute
	 * releases its key when the capped worker-day claim denies the load.
	 */
	function leavesCallerRunRecordOpen(error: unknown) {
		if (runRecordFinished || options?.runRecordHandle == null) return false
		if (callerOwnsScheduledJobRun && isTransientJobExecutionError(error)) {
			return true
		}
		return options.claimWorkerDay != null && isPreRunUsageDenial(error)
	}
	function resolveThrownRunError(error: unknown): {
		error: unknown
		logs: Array<string> | undefined
	} {
		if (
			options?.signal &&
			isCallerDisconnectAbort(options.signal) &&
			error instanceof Error &&
			error.name === 'AbortError'
		) {
			return {
				error: createCallerDisconnectedExecutionError(),
				logs: capturedLogs ?? [callerDisconnectedSandboxLog],
			}
		}
		return { error, logs: capturedLogs }
	}
	let executionContextMetadata: ExecutionContextRunMetadata | null = null
	function withRunId<T extends ExecuteResult>(
		result: T,
	): T & {
		runId?: string
		serverTiming?: Array<ExecuteServerTimingEntry>
		executionContextMetadata?: ExecutionContextRunMetadata
	} {
		const withMetadata = executionContextMetadata
			? { ...result, executionContextMetadata }
			: result
		const timed =
			runServerTiming.length > 0
				? { ...withMetadata, serverTiming: [...runServerTiming] }
				: withMetadata
		if (!exposeRunId || !runRecordHandle) return timed
		return { ...timed, runId: runRecordHandle.id }
	}
	const executionRoutingActorId = callerContext.request?.actor?.userId ?? null
	const resolveExecutionRouting = options?.resolveExecutionRouting ?? null
	const executionRouting =
		options?.executionRouting ??
		(resolveExecutionRouting && executionRoutingActorId
			? await resolveExecutionRouting()
			: null)
	if (executionRouting) {
		const routing = executionRouting
		const parentContext =
			routing.parentRunRecord ??
			options?.runRecord ??
			runRecordHandle?.context ??
			null
		const parentRunId = routing.parentRunId ?? runRecordHandle?.id ?? null
		// The context run gets its own record, owned by the context session,
		// so the automation's record keeps its usual owner and finish path.
		const contextRunRecord = parentContext
			? beginRunRecord({
					env,
					userId: callerContext.request?.org.id ?? null,
					context: {
						...parentContext,
						// Job counters count the automation's own record only.
						jobId: null,
						idempotencyKey: null,
						invocationId: null,
						parentRunId,
					},
					request: callerContext.request,
					waitUntil,
				})
			: null
		const parentRunHandles = [
			runRecordHandle,
			routing.parentRunHandle ?? null,
		].filter(
			(handle, index, list): handle is RunRecordHandle =>
				handle != null &&
				list.findIndex((other) => other?.id === handle.id) === index,
		)
		const applyExecutionContextMetadata = async (
			metadata: ExecutionContextRunMetadata,
			options?: { persistRunning?: boolean },
		) => {
			executionContextMetadata = metadata
			if (parentContext) {
				parentContext.metadata = {
					...parentContext.metadata,
					executionContext: metadata,
				}
			}
			for (const handle of parentRunHandles) {
				if (handle.context !== parentContext) {
					handle.context.metadata = {
						...handle.context.metadata,
						executionContext: metadata,
					}
				}
			}
			if (options?.persistRunning !== false) {
				await Promise.all([
					...parentRunHandles.map((handle) =>
						updateRunningRunRecordMetadata({ env, handle }),
					),
					routing.onRoutingUpdate
						? Promise.resolve(routing.onRoutingUpdate(metadata))
						: Promise.resolve(),
				])
			}
		}
		let routed: Awaited<ReturnType<typeof runAutomationOnContext>>
		try {
			// The context's writes are counted on its run row, so it must exist
			// before the context can make one.
			if (options?.workflowStepRunId && contextRunRecord) {
				await ensureRunRecordStarted({ env, handle: contextRunRecord })
			}
			routed = await runAutomationOnContext({
				env,
				callerContext,
				routing: options?.assertCanDispatch
					? { ...routing, assertCanDispatch: options.assertCanDispatch }
					: routing,
				runRecord: contextRunRecord,
				params,
				// Wait out the run's cloud budget plus its deadline cancel, so a
				// run that hits its deadline reports that here instead of being
				// handed off at the deadline; routing stops just past it.
				waitMs:
					(routing.needsResult
						? backgroundExecutorTimeoutMs
						: Math.min(
								options?.executorTimeoutMs ?? automationContextWaitMs,
								automationContextWaitMs,
							)) + ecpLostAfterDeadlineMs,
				...(options?.signal ? { signal: options.signal } : {}),
				onRoutingUpdate: (metadata) => applyExecutionContextMetadata(metadata),
			})
		} catch (error) {
			await abandonRunRecord({ env, handle: contextRunRecord })
			if (!leavesCallerRunRecordOpen(error) && !runRecordFinished) {
				const resolved = resolveThrownRunError(error)
				await finishObservedRun({
					status: 'error',
					logs: resolved.logs,
					error: resolved.error,
				})
			}
			throw error
		}
		if (
			(routed.kind === 'cloud' || routed.kind === 'done') &&
			routed.metadata
		) {
			await applyExecutionContextMetadata(routed.metadata, {
				persistRunning:
					routed.kind === 'cloud' ||
					(routed.kind === 'done' && routed.deferred != null),
			})
		}
		if (routed.kind !== 'done') {
			await abandonRunRecord({ env, handle: contextRunRecord })
		}
		if (routed.kind === 'error') {
			await finishObservedRun({
				status: 'error',
				error: routed.error,
				logs: [routed.error.message],
			})
			return withRunId({
				result: undefined,
				error: routed.error.message,
				logs: [routed.error.message],
			})
		}
		if (routed.kind === 'done' && routed.deferred && routing.needsResult) {
			// A retried step must not run alongside the attempt it replaces.
			const { contextId, runId } = routed.deferred
			await withDeadline(
				{
					label: 'session.cancel',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					sessionStub(env, contextId).cancel({
						runId,
						reason: 'caller_cancelled',
					}),
			).catch((cancelError: unknown) =>
				reportHandledError(
					'run-kody-registry-deferred-step-cancel',
					cancelError,
				),
			)
			const message = workflowStepContextPendingMessage({
				context: routed.deferred.context,
				runId: routed.deferred.runId,
				timeoutMs: backgroundExecutorTimeoutMs,
			})
			await finishObservedRun({
				status: 'error',
				error: Object.assign(new Error(message), {
					name: 'ExecutionContextResultPending',
				}),
				logs: [message],
			})
			return withRunId({ result: undefined, error: message, logs: [message] })
		}
		if (routed.kind === 'done' && routed.deferred) {
			await Promise.all([
				ensureRunRecordStarted({ env, handle: runRecordHandle }),
				ensureRunRecordStarted({ env, handle: contextRunRecord }),
			])
			if (runRecordHandle) {
				let attached = false
				const { contextId, runId } = routed.deferred
				try {
					const attachResult = await withDeadline(
						{
							label: 'session.attach_parent_run_record',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							sessionStub(env, contextId).attachParentRunRecord({
								runId,
								parentRunRecord: runRecordHandle,
							}),
					)
					attached = attachResult.attached === true
				} catch (attachError: unknown) {
					reportHandledError(
						'run-kody-registry-attach-parent-run-record',
						attachError,
					)
				}
				if (attached) {
					runRecordFinished = true
				} else {
					await finishObservedRun({
						status: 'error',
						error: Object.assign(
							new Error(
								'Deferred execution-context run could not attach its parent run record for terminal settlement.',
							),
							{ name: 'ExecutionContextAttachFailed' },
						),
						logs: routed.result.logs ?? [],
					})
				}
			}
			const { result } = routed
			return withRunId({
				...result,
				executionContext: routed.deferred,
			})
		}
		if (routed.kind === 'done') {
			await ensureRunRecordStarted({ env, handle: contextRunRecord })
			const { result } = routed
			await finishObservedRun(
				result.error
					? {
							status: 'error',
							error: new Error(result.error),
							logs: result.logs ?? [],
						}
					: {
							status: 'success',
							result: result.result,
							logs: result.logs ?? [],
						},
			)
			return withRunId({
				...result,
			})
		}
	}
	// Host-observed run outcome for static-call reclassification. Default to
	// failed so an early throw before execute still treats buffered throws as
	// real errors. Set false only when execute returns without `error`.
	let staticCallRunFailed = true
	let staticCallMeterTools:
		| ReturnType<typeof createPackageStaticCallMeterTools>
		| undefined
	try {
		// Hydration can install additional published-package sources (literal
		// dynamic `import("kody:@...")` targets); keep a reference so error
		// rewriting below scans the same module graph the sandbox executed.
		options?.executeTrace?.phase('hydrate')
		await reportExecutePhaseProgress(
			reportProgress,
			'hydrate',
			options?.buildWorkflowId,
		)
		const hydrateStartedAtMs = Date.now()
		const taskDispatch =
			options?.taskModule && 'prepared' in options.taskModule
				? options.taskModule
				: null
		const prepared = taskDispatch?.prepared
		const taskPreparation =
			options?.taskModule && 'prepare' in options.taskModule
				? options.taskModule
				: null
		preparingArtifact = true
		const {
			modules: hydratedModules,
			dynamicDependencyPackageIds,
			reportedCallerModules,
		} = prepared
			? {
					modules: prepared.bundle.modules,
					dynamicDependencyPackageIds: prepared.dynamicDependencyPackageIds,
					reportedCallerModules: prepared.reportedCallerModules,
				}
			: await hydrateKodyRuntimeModules({
					env,
					baseUrl: callerContext.baseUrl,
					userId: callerContext.request?.org.id ?? null,
					modules: bundle.modules,
				})
		preparingArtifact = false
		// After every build cache and dynamic-import hydration, so a takedown
		// reaches warm exports, jobs, and execute within the denylist TTL.
		await assertWorkerModulesWasmAllowed(env, hydratedModules)
		if (taskPreparation || prepared) {
			if (await mayResolveComputedKodyImports(hydratedModules)) {
				if (taskPreparation) {
					taskPreparation.prepare(null, {})
					return { result: undefined, logs: [] }
				}
				throw new Error(
					'Computed Kody package imports are unavailable in MCP tasks.',
				)
			}
		}
		runServerTiming.push({
			name: 'hydrate',
			durationMs: Date.now() - hydrateStartedAtMs,
		})
		const agentConversationId = options?.conversationId?.trim()
		const agentUserId = callerContext.user?.userId
		if (
			agentConversationId &&
			agentUserId &&
			dynamicDependencyPackageIds.length > 0
		) {
			await scheduleAgentPackageConversationUses(
				env,
				{
					userId: agentUserId,
					packageIds: dynamicDependencyPackageIds,
					conversationId: agentConversationId,
				},
				waitUntil,
			)
		}
		options?.executeTrace?.phase('provider-assembly')
		await reportExecutePhaseProgress(
			reportProgress,
			'provider-assembly',
			options?.buildWorkflowId,
		)
		const providerAssemblyStartedAtMs = Date.now()
		const grantedPackageStorageIds = collectPackageStorageGrantIds({
			packageContext: options?.packageContext ?? null,
			dependencies: bundle.dependencies ?? [],
			dynamicDependencyPackageIds,
		})
		const packageApps = await resolvePackageAppRunLocations({
			env,
			baseUrl: callerContext.baseUrl,
			packageIds: grantedPackageStorageIds,
		})
		// Static package export calls report through a sandbox bridge with a
		// bundler-stamped callee package id; accept direct *and* transitive
		// static dependency ids recorded at build time so a re-export chain
		// that meters once at the innermost layer is not dropped host-side
		// (mismatches are still dropped). This is still tighter than the
		// packageStorage grant set, which additionally includes the run's own
		// package id and dynamic-import dependencies. Throws are buffered
		// until finalize with the host run outcome so caught throws become
		// `caught` (alert math counts `error` only).
		staticCallMeterTools = createPackageStaticCallMeterTools({
			env,
			userId: callerContext.request?.org.id ?? null,
			request: callerContext.request,
			grantedPackageIds: new Set(
				(bundle.dependencies ?? [])
					.map((dependency) => dependency.packageId)
					.filter((packageId): packageId is string => Boolean(packageId)),
			),
		})
		const packageEventTools = callerContext.user?.userId
			? createLazyRunPackageEventTools({
					env,
					baseUrl: callerContext.baseUrl,
					callerContext,
					runPackageContext: options?.packageContext ?? null,
					loadedPackageIds: grantedPackageStorageIds,
					knownPackages: (bundle.dependencies ?? []).flatMap((dependency) =>
						dependency.packageId
							? [
									{
										packageId: dependency.packageId,
										kodyId: dependency.kodyId,
										sourceId: dependency.sourceId,
									},
								]
							: [],
					),
					parentRunRecord:
						options?.runRecord ?? runRecordHandle?.context ?? null,
					packageInvokeDepth: options?.packageInvokeDepth ?? 0,
					waitUntil: options?.waitUntil,
				})
			: undefined
		const callMap = options?.credentialCallMap ?? null
		let pinnedCallMap = callMap?.map ?? null
		const credentialEntryPackageIds = credentialNeedsEntryPackageIds({
			packageContext: options?.packageContext ?? null,
			computedImportCalleePackageId:
				options?.computedImportCalleePackageId ?? null,
			dependencies: bundle.dependencies ?? [],
			dynamicDependencyPackageIds,
		})
		if (callMap && !callMap.checked) {
			const { warnings, map } = await validateCredentialCallMap({
				env,
				request: callerContext.request ?? null,
				map: callMap.map,
				packageIds: credentialEntryPackageIds,
				strict: callMap.strict,
				baseUrl: callerContext.baseUrl,
			})
			if (warnings.length > 0) callMap.onWarnings?.(warnings)
			pinnedCallMap = map
		}
		const credentialClientBinding = newRunCredentialClientBinding()
		const credentialClientTools = createRunCredentialClientToolOptions({
			env,
			callerContext,
			binding: credentialClientBinding,
			runPackageId: options?.packageContext?.packageId ?? null,
			entryPackageIds: credentialEntryPackageIds,
			callMap: pinnedCallMap,
			waitUntil: options?.waitUntil,
		})
		const packageSecretRefKey = createPackageSecretRefKey()
		const executorStorageContext = {
			sessionId: normalizedStorageContext?.sessionId ?? null,
			appId: normalizedStorageContext?.appId ?? null,
			packageId:
				// Run package id for the nested personal-secret rule (GHSA-5fv3).
				options?.packageContext?.packageId ??
				normalizedStorageContext?.packageId ??
				null,
			storageId: normalizedStorageContext?.storageId ?? null,
		}
		const onConsole = options?.onConsole
		const redactEarlierLogs = onConsole?.redact
		const executor = createExecuteExecutor({
			env,
			...(onConsole
				? {
						onConsole: (lines: Array<string>) =>
							onConsole(
								lines.map((line) => secretRedactor.redactLogMessage(line)),
							),
					}
				: {}),
			exports: options?.executorExports ?? workerExports,
			platformCode: options?.platformCode,
			timeoutMs: options?.executorTimeoutMs,
			signal: options?.signal,
			gatewayProps: {
				reportedCallerModules: {
					...bundle.reportedCallerModules,
					...reportedCallerModules,
				},
				workflowStepRunId: options?.workflowStepRunId ?? null,
				baseUrl: callerContext.baseUrl,
				legacyCredentialPicks: credentialCallMapToJson(pinnedCallMap),
				userId: callerContext.request?.org.id ?? null,
				email: callerContext.request
					? entitlementEmailForOwner(
							callerContext,
							callerContext.request.org.id,
						)
					: null,
				request: callerContext.request,
				storageContext: executorStorageContext,
				grantedSecretAuthorityPackageIds: [...grantedPackageStorageIds],
				packageSecretRefKey,
				executionId: crypto.randomUUID(),
				credentialClientBinding: credentialClientTools
					? credentialClientBinding
					: null,
			},
			modules: hydratedModules,
			// Package-context runs are saved-package code; do not count their fetch hosts.
			rawFetchHostSink: options?.packageContext
				? undefined
				: options?.rawFetchHostSink,
			recordExecuteUsage:
				options?.skipExecuteUsage === true
					? false
					: shouldRecordExecuteUsageForRun({
							surface: observedRunSurface(options),
							hasPackageContext: Boolean(options?.packageContext),
						}),
			surface: resolveDynamicWorkerDaySurface({
				surface: options?.runRecord?.surface,
				handleSurface: options?.runRecordHandle?.context.surface,
				runSurface: options?.runSurface,
				hasPackageContext: Boolean(options?.packageContext),
			}),
			packageId: options?.packageContext?.packageId ?? null,
			executeShape: options?.executeShape,
			onWorkerId: runRecordHandle
				? (workerId) => {
						runRecordHandle.context = {
							...runRecordHandle.context,
							metadata: {
								...runRecordHandle.context.metadata,
								[executeWorkerIdMetadataKey]: workerId,
							},
						}
					}
				: undefined,
			claimWorkerDay: taskDispatch
				? async (workerId) => {
						if (workerId !== taskDispatch.prepared.billingWorkerId) {
							throw new Error(
								'The prepared execute artifact does not match its worker-day claim.',
							)
						}
						return { created: taskDispatch.workerDayCreated }
					}
				: options?.claimWorkerDay,
			assertCanDispatch: options?.assertCanDispatch,
			onEvaluateDispatched: startEvidence
				? (moduleChars, paramsChars) => {
						options?.executeTrace?.dispatch(moduleChars, paramsChars)
						if (startEvidence.started === false) startEvidence.started = null
					}
				: undefined,
			waitUntil: options?.waitUntil,
		})
		const workflowTools =
			options?.workflowTools ??
			createWorkflowTools({
				env,
				callerContext,
				packageContext: options?.packageContext ?? null,
			})
		const computedPackageImportTools =
			(prepared
				? {
						async callDefault() {
							throw new Error(
								'Computed Kody package imports are unavailable in MCP tasks.',
							)
						},
					}
				: options?.computedPackageImportTools) ??
			(callerContext.user?.userId
				? createComputedPackageImportTools({
						env,
						baseUrl: callerContext.baseUrl,
						callerContext,
						packageContext: options?.packageContext ?? null,
						packageInvokeDepth: options?.packageInvokeDepth,
						emailTools: options?.emailTools,
						workflowTools,
						additionalTools: options?.additionalTools,
						skipCapabilityRegistry: options?.skipCapabilityRegistry,
						capabilityRegistry: options?.capabilityRegistry,
						waitUntil: options?.waitUntil,
						signal: options?.signal,
						executorTimeoutMs: options?.executorTimeoutMs,
						workflowStepRunId: options?.workflowStepRunId ?? null,
						computedImportDepth: options?.computedImportDepth ?? 0,
						conversationId: options?.conversationId ?? null,
						credentialCallMap: pinnedCallMap,
					})
				: undefined)
		// Register the package_storage_* tools whenever the run has a user, even
		// with an empty grant set: an unauthorized packageStorage() call then
		// fails with the structured provenance message instead of a bare
		// missing-capability TypeError.
		const packageStorageTools = callerContext.user?.userId
			? {
					grantedPackageIds: grantedPackageStorageIds,
					runPackageId: options?.packageContext?.packageId ?? null,
				}
			: undefined
		const packageSecretTools = callerContext.user?.userId
			? createPackageSecretTools({
					packageSecretRefKey,
					env,
					callerContext,
					runPackageId: options?.packageContext?.packageId ?? null,
					grantedPackageIds: grantedPackageStorageIds,
				})
			: undefined
		const realtimePackageId = options?.packageRealtime
			? options.packageContext?.packageId
			: undefined
		const provider = await buildKodyProvider(env, callerContext, {
			trackSecretInputValue: (value) =>
				trackSecretValueForms(secretRedactor.track, value),
			redactEarlierLogs:
				redactEarlierLogs &&
				(() => redactEarlierLogs(secretRedactor.redactLogMessage)),
			additionalTools: realtimePackageId
				? {
						...options?.additionalTools,
						[packageRunRealtimeToolName]: createPackageRunRealtimeTool({
							env,
							callerContext,
							packageId: realtimePackageId,
						}),
					}
				: options?.additionalTools,
			packageStorageTools,
			packageSecretTools,
			credentialClientTools,
			emailTools: options?.emailTools,
			workflowTools,
			packageEventTools,
			skipCapabilityRegistry: options?.skipCapabilityRegistry,
			capabilityRegistry: options?.capabilityRegistry,
			buildWorkflowId: options?.buildWorkflowId,
			reportProgress,
			waitUntil: options?.waitUntil,
			...(credentialClientTools ? { credentialClientBinding } : {}),
		})
		// The sandbox only sees a failed capability's message. Keep the host
		// error so a run that failed with it can still report its type.
		const lastCapabilityFailure: { error?: unknown } = {}
		provider.fns = Object.fromEntries(
			Object.entries(provider.fns).map(([name, fn]) => [
				name,
				async (...args: Array<unknown>) => {
					if (startEvidence) startEvidence.started = true
					try {
						return await fn(...args)
					} catch (error) {
						lastCapabilityFailure.error = error
						throw error
					}
				},
			]),
		)
		if (runRecordHandle) {
			const timing = createCloudCallTiming()
			cloudCallTiming = timing
			provider.fns = Object.fromEntries(
				Object.entries(provider.fns).map(([name, fn]) => [
					name,
					(...args: Array<unknown>) => timing.measure(() => fn(...args)),
				]),
			)
		}
		runServerTiming.push({
			name: 'provider-assembly',
			durationMs: Date.now() - providerAssemblyStartedAtMs,
		})
		const runtimeHelperContext = {
			env,
			callerContext,
			capabilityMap: {},
			provider,
			packageStorageTools,
			packageSecretTools,
			credentialClientTools,
			emailTools: options?.emailTools,
			workflowTools,
			packageEventTools,
			computedPackageImportTools,
			staticCallMeterTools,
		}
		const runtimeHelperPreludes =
			createRuntimeHelperPreludes(runtimeHelperContext)
		const runtimeHelperPreludeSource =
			runtimeHelperPreludes.length > 0
				? `${runtimeHelperPreludes.join('\n')}\n`
				: ''
		// Mirrors the `__kodyRuntime` object below: a helper whose prelude is
		// omitted reaches the sandbox as `undefined` / `null`, so guard-less
		// access to it is what the unbound-helper error rewrite looks for.
		const unboundOptionalRuntimeHelperNames =
			createUnboundOptionalRuntimeHelperNames(runtimeHelperContext)
		const runtimeHelperRuntimePropertySource =
			createRuntimeHelperRuntimePropertySource()
		const bundleRuntimeModulePath = findKodyRuntimeModulePath(hydratedModules)
		const wrapped = `async (__invocation = {}) => {
  const __kodyPackageApps = (() => {
    const incoming = __invocation.packageApps;
    const apps = Object.create(null);
    if (incoming == null || typeof incoming !== 'object') return Object.freeze(apps);
    for (const [packageId, app] of Object.entries(incoming)) {
      if (app == null || typeof app !== 'object') continue;
      apps[packageId] = Object.freeze({
        hostedUrl: typeof app.hostedUrl === 'string' ? app.hostedUrl : null,
        appBasePath: typeof app.appBasePath === 'string' ? app.appBasePath : null,
      });
    }
    return Object.freeze(apps);
  })();
  const __kodyTrustedPackageContext = (() => {
    const incoming = __invocation.packageContext;
    if (incoming == null || typeof incoming !== 'object') return null;
    const snapshot = {
      packageId: incoming.packageId,
      kodyId: incoming.kodyId,
    };
    if ('sourceId' in incoming) snapshot.sourceId = incoming.sourceId;
    const app = __kodyPackageApps[incoming.packageId];
    if (app) {
      snapshot.hostedUrl = app.hostedUrl;
      snapshot.appBasePath = app.appBasePath;
    }
    return Object.freeze(snapshot);
  })();
  const __kodyTrustedPackageId =
    typeof __kodyTrustedPackageContext?.packageId === 'string' &&
    __kodyTrustedPackageContext.packageId.trim() !== ''
      ? __kodyTrustedPackageContext.packageId
      : null;
${runtimeHelperPreludeSource}
  const { AsyncLocalStorage: __KodyAsyncLocalStorage } = await import('node:async_hooks');
  const __kodyRuntimeStorageSymbol = Symbol.for('kody.runtimeStorage');
  const __kodyGlobal = globalThis;
  const __kodyRuntimeStorage =
    __kodyGlobal[__kodyRuntimeStorageSymbol] ??
    (__kodyGlobal[__kodyRuntimeStorageSymbol] = new __KodyAsyncLocalStorage());
  const __kodyRuntime = {
    // Internal proxy. User modules reach it only via import { kody } from 'kody:runtime'.
    kody: ${kodyProviderEvaluateBindingName},
${runtimeHelperRuntimePropertySource}
    __kodyRealtimePackageId: ${JSON.stringify(realtimePackageId ?? null)},
    packageContext: __kodyTrustedPackageContext,
    packageApps: __kodyPackageApps,
  };
  try {
    // Seal dispatcher-backed store members and evaluate the shared runtime
    // before any package/user module so captured intrinsics and the sealed
    // authority getter are genuine (GHSA-5fv3).
    for (const __kodySealedKey of ['kody', '__kodyPackageSecrets']) {
      if (__kodySealedKey in __kodyRuntime) {
        Object.defineProperty(__kodyRuntime, __kodySealedKey, { writable: false, configurable: false });
      }
    }
    return await __kodyRuntimeStorage.run(__kodyRuntime, async () => {
      const __kodyRuntimeModule = ${bundleRuntimeModulePath ? `await import(${JSON.stringify(`./${bundleRuntimeModulePath}`)})` : 'null'};
      const __kodyRunEntrypoint = async () => {
        const __kodyModule = await import(${JSON.stringify(`./${bundle.mainModule}`)});
        const __kodyEntrypoint = __kodyModule?.default;
        if (typeof __kodyEntrypoint !== 'function') {
          throw new Error('Kody execute modules must default export a function.');
        }
        return await __kodyEntrypoint(__invocation.params);
      };
      // Install the trusted per-package bindings (GHSA-5fv3) in the runtime
      // module's private scope. Only this host wrapper holds them.
      return typeof __kodyPackageBindings !== 'undefined' &&
        __kodyPackageBindings != null &&
        typeof __kodyRuntimeModule?.__kodyRunWithPackageBindings === 'function'
        ? await __kodyRuntimeModule.__kodyRunWithPackageBindings(
            __kodyPackageBindings,
            __kodyRunEntrypoint,
            typeof __kodyCredentialRuntimeFor === 'function' ? __kodyCredentialRuntimeFor : undefined,
          )
        : await __kodyRunEntrypoint();
    });
  } finally {
    // Deliver buffered static package export call usage events while the
    // sandbox RPC dispatchers are still live. Metering never breaks the
    // run it observes, and the bounded race keeps a slow metering bridge
    // from owning the run's tail latency.
    if (typeof __kodyStaticCallMeter !== 'undefined' && __kodyStaticCallMeter != null) {
      try {
        let __kodyStaticCallMeterFlushTimer;
        await Promise.race([
          __kodyStaticCallMeter.flush(),
          new Promise((resolve) => {
            __kodyStaticCallMeterFlushTimer = setTimeout(resolve, 2_000);
          }),
        ]);
        clearTimeout(__kodyStaticCallMeterFlushTimer);
      } catch {}
    }
  }
}`
		if (taskPreparation) {
			const request = callerContext.request
			const billingWorkerId = await createDynamicWorkerBillingId({
				userId: callerContext.request?.org.id ?? null,
				storageContext: executorStorageContext,
				code: wrapped,
				userModules: executeBillingModules(hydratedModules),
			})
			taskPreparation.prepare(
				{
					bundle: { ...bundle, modules: hydratedModules },
					wrapped,
					billingWorkerId,
					dynamicDependencyPackageIds,
					reportedCallerModules,
				},
				{
					...(options?.packageContext?.packageId.trim()
						? { packageId: options.packageContext.packageId.trim() }
						: {}),
					...usageConnectionFieldsFromRequest(request),
				},
			)
			return { result: undefined, logs: [] }
		}
		if (prepared && wrapped !== prepared.wrapped) {
			throw new Error(
				'The prepared execute artifact no longer matches the available runtime helpers.',
			)
		}
		try {
			const providers: Array<ResolvedProvider> = [
				provider,
				...createRuntimeHelperExtraProviders(runtimeHelperContext),
			]
			options?.executeTrace?.phase('sandbox')
			await reportExecutePhaseProgress(
				reportProgress,
				'sandbox',
				options?.buildWorkflowId,
			)
			const sandboxStartedAtMs = Date.now()
			let result: KodyExecuteResult
			try {
				const evaluate = () =>
					executor.execute(prepared?.wrapped ?? wrapped, providers, {
						params,
						packageContext: options?.packageContext ?? null,
						packageApps,
					})
				result = prepared
					? await evaluate()
					: await runWithTransientDurableObjectResetRetry({
							operation: evaluate,
							retryableResultError: (executeResult) =>
								executeResult.error ?? null,
							shouldRetry: ({ result: executeResult }) =>
								!evaluationHasHostMediatedSideEffects(
									executeResult?.hostMediatedSideEffects,
								),
							signal: options?.signal,
							onRetry: ({ attempt, nextDelayMs, error }) => {
								console.warn(
									JSON.stringify({
										message:
											'runBundledModuleWithRegistry transient Durable Object reset',
										attempt,
										nextDelayMs,
										errorMessage: getErrorMessage(error),
									}),
								)
							},
						})
			} finally {
				const sandboxMs = Date.now() - sandboxStartedAtMs
				runServerTiming.push({
					name: 'sandbox',
					durationMs: sandboxMs,
				})
				if (runRecordHandle) {
					runRecordHandle.context = {
						...runRecordHandle.context,
						metadata: {
							...runRecordHandle.context.metadata,
							sandboxMs,
						},
					}
				}
			}
			options?.executeTrace?.phase('result')
			const sanitizedResult = sanitizeExecuteResult(result, secretRedactor)
			capturedLogs = sanitizedResult.logs
			if (startEvidence && !result.error) {
				startEvidence.started = true
			}
			if (prepared && isTransientDurableObjectResetError(result.error)) {
				throw new Error(sanitizedResult.error)
			}
			if (!result.error) {
				staticCallRunFailed = false
				await finishObservedRun({
					status: 'success',
					logs: sanitizedResult.logs ?? [],
					result: sanitizedResult.result,
				})
				await recordPackageExportUsage('success')
				return withRunId(sanitizedResult)
			}
			const rewrittenMessage =
				(await rewriteUnboundRuntimeHelperError({
					error: result.error,
					modules: hydratedModules,
					unboundHelperNames: unboundOptionalRuntimeHelperNames,
				})) ??
				// A stored pre-fix bundle the load site could not rebuild runs an
				// inlined package as the caller; say so and how to fix it.
				(await describePreBindingIdentityError({
					message: getErrorMessage(result.error),
					artifact: {
						modules: bundle.modules,
						dependencies: bundle.dependencies ?? [],
						packageContext: options?.packageContext ?? null,
						...(bundle.packageBindingRewrite === undefined
							? {}
							: {
									packageBindingRewrite: bundle.packageBindingRewrite,
								}),
					},
				}))
			const capabilityError =
				!rewrittenMessage &&
				lastCapabilityFailure.error instanceof Error &&
				lastCapabilityFailure.error.message === result.error
					? lastCapabilityFailure.error
					: undefined
			const finalResult = rewrittenMessage
				? {
						...sanitizedResult,
						error: secretRedactor.redactErrorMessage(rewrittenMessage),
						errorCode: undefined,
					}
				: capabilityError
					? { ...sanitizedResult, capabilityError }
					: sanitizedResult
			if (
				callerOwnsScheduledJobRun &&
				isTransientJobExecutionError(finalResult.error)
			) {
				// Leave the claimed run `running` so the job scheduler can
				// abandon it and retry the same scheduledFor. Finishing as
				// error would make the idempotency replay permanent — the
				// next claim would replay the terminal row instead of
				// retrying the occurrence (D1 blips, DO isolate resets,
				// storage-estimate misses). Buffered static-call throws are
				// not terminal fleet errors: rewrite them to `caught` on
				// finalize (same as a successful run that handled a throw).
				staticCallRunFailed = false
				return withRunId(finalResult)
			}
			const namedExecutionError = createNamedExecutionError(finalResult.error)
			await finishObservedRun({
				status: 'error',
				logs: finalResult.logs ?? [],
				error: namedExecutionError,
				classificationError: capabilityError,
			})
			// Prefer TimeoutError naming for sandbox timeouts; keep the original
			// error otherwise so structured codes / names survive stringification.
			await recordPackageExportUsage(
				'error',
				namedExecutionError.name === 'TimeoutError'
					? namedExecutionError
					: finalResult.error,
			)
			return withRunId(finalResult)
		} catch (error) {
			if (leavesCallerRunRecordOpen(error)) {
				staticCallRunFailed = false
				throw error
			}
			if (!runRecordFinished) {
				const resolved = resolveThrownRunError(error)
				await finishObservedRun({
					status: 'error',
					logs: resolved.logs,
					error: resolved.error,
				})
			}
			throw error
		}
	} catch (error) {
		if (leavesCallerRunRecordOpen(error)) {
			staticCallRunFailed = false
			throw error
		}
		if (!runRecordFinished) {
			const resolved = resolveThrownRunError(error)
			await finishObservedRun({
				status: 'error',
				logs: resolved.logs,
				error: resolved.error,
			})
		}
		await recordPackageExportUsage('error', error)
		throw error
	} finally {
		// Host-side static-call writes can be up to 200 sequential rollups.
		// Prefer waitUntil so metering finishes after the response; otherwise
		// keep the same 2s bound as the sandbox flush race so a slow sink
		// cannot own the run's return latency.
		const finalizePromise = staticCallMeterTools?.finalize({
			runFailed: staticCallRunFailed,
		})
		if (!finalizePromise) {
			// No meter for this run.
		} else if (waitUntil) {
			waitUntil(finalizePromise)
		} else {
			try {
				let finalizeTimer: ReturnType<typeof setTimeout> | undefined
				await Promise.race([
					finalizePromise,
					new Promise<void>((resolve) => {
						finalizeTimer = setTimeout(resolve, 2_000)
					}),
				])
				clearTimeout(finalizeTimer)
			} catch (error) {
				reportHandledError('run-kody-registry-finalize-metering', error)
				// Metering never breaks the run it observes.
			}
		}
	}
}
/**
 * A guard-less access to an unbound optional `kody:runtime` helper (for
 * example `email.getMessage(...)` outside an email-triggered run)
 * throws a bare TypeError that gives the caller no path to self-correct.
 * Enrich the message so `getExecutionErrorDetails` can attach a structured
 * next step naming the unbound helper.
 */
async function rewriteUnboundRuntimeHelperError(input: {
	error: unknown
	modules: WorkerLoaderModules
	unboundHelperNames: ReadonlySet<string>
}) {
	const message = getErrorMessage(input.error)
	const access = await findUnboundRuntimeHelperAccess({
		errorMessage: message,
		modules: input.modules,
		unboundHelperNames: input.unboundHelperNames,
	})
	if (!access) return null
	return createUnboundRuntimeHelperMessage({
		originalMessage: message,
		helperName: access.helperName,
		reference: access.reference,
	})
}

function trackPersistedSecretInputValues(
	capabilityName: string,
	args: Record<string, unknown>,
	track?: (value: string) => void,
) {
	if (!track) return
	if (capabilityName === 'secretSet' && typeof args.value === 'string') {
		track(args.value)
		return
	}
	if (capabilityName === 'secretSetMany' && Array.isArray(args.secrets)) {
		for (const entry of args.secrets) {
			if (isRecord(entry) && typeof entry.value === 'string') {
				track(entry.value)
			}
		}
	}
}

function sanitizeExecuteResult(
	result: KodyExecuteResult,
	secretRedactor: ExecutionSecretRedactor,
): KodyExecuteResult {
	const redactedResult = secretRedactor.redactUnknown(result.result)
	const logs = Array.isArray(result.logs)
		? result.logs.map((entry) => secretRedactor.redactLogMessage(entry))
		: result.logs
	const error = redactExecuteError(result.error, secretRedactor)
	const note = secretRedactor.weakRedactionNote()
	return {
		...result,
		result: redactedResult,
		logs: note ? [...(logs ?? []), note] : logs,
		error,
		...(result.errorCode && {
			errorCode: secretRedactor.redactErrorMessage(result.errorCode),
		}),
	}
}

function redactExecuteError(
	error: ExecuteResult['error'],
	secretRedactor: ExecutionSecretRedactor,
): ExecuteResult['error'] {
	if (error === undefined) return undefined
	// A thrown message is not parsed, so every value goes wherever it appears.
	if (typeof error === 'string') return secretRedactor.redactErrorMessage(error)
	const redacted = secretRedactor.redactUnknown(error)
	if (typeof redacted === 'string') return redacted
	if (redacted instanceof Error) return redacted.message
	return String(redacted)
}

function normalizeStorageContext(
	storageContext: McpCallerContext['storageContext'] | null,
) {
	if (!storageContext) return null
	return {
		sessionId: storageContext.sessionId ?? null,
		appId: storageContext.appId ?? null,
		packageId: storageContext.packageId ?? null,
		storageId: storageContext.storageId ?? null,
	}
}
