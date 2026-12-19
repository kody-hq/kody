import type { McpToolNames } from './mcp-tools.ts'
import { withLanding } from '../secrets/echo-redaction.ts'
import { createDynamicWorkerCompatibilityOptions } from '../dynamic-worker-compatibility.ts'
import { createStableDynamicWorkerId } from '../mcp/dynamic-worker-id.ts'
import type { JsonAuthFailureRule } from '../integrations/auth-failure-detection-match.ts'
import type { DynamicWorkerUsageTailProps } from '../usage/dynamic-worker-cpu.ts'
import type { OrgHost } from './worker.ts'
import {
	OrgHostError,
	sanitizeOrgHostError,
	type OrgHostFailureKind,
	type OrgHostStage,
} from './error.ts'
import {
	recordPlatformHostEvent,
	type PlatformHostEventKind,
} from './telemetry.ts'

declare const __KODY_ORG_HOST_SOURCE__: string

/** Loader id suffix for per-org `org-host` isolates that carry a CPU tail. */
const orgHostUsageTailLoaderIdSuffix = '-cpu1'

type UsageTailLoopback = {
	DynamicWorkerUsageTail?: (options: {
		props: DynamicWorkerUsageTailProps
	}) => Fetcher
}

function sanitizeOrgHostResponseStream(
	response: Response,
	stage: OrgHostStage,
	analytics?: AnalyticsEngineDataset,
): Response {
	const body = response.body
	if (!body) return response
	const reader = body.getReader()
	const bodyStartedAt = analytics ? performance.now() : 0
	let cancelled = false
	const sanitizedBody = new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read()
				if (cancelled) return
				if (done) {
					controller.close()
					return
				}
				controller.enqueue(value)
			} catch (error) {
				if (cancelled) return
				if (analytics) {
					recordPlatformHostEvent(
						analytics,
						stage,
						'stream_error',
						bodyStartedAt,
					)
				}
				throw sanitizeOrgHostError(error, stage, 'rpc_error')
			}
		},
		async cancel(reason) {
			cancelled = true
			// Best-effort stream cleanup on consumer cancel; errors must not leak.
			await reader.cancel(reason).catch(() => {})
		},
	})
	return new Response(sanitizedBody, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	})
}

// A separate namespace from tenant code. Never claim a tenant worker-day
// or record dynamic_worker_cpu for platform work; when loopbackExports carries
// DynamicWorkerUsageTail, attach it with capabilityProxyOrgHost so org-host
// CPU is attributed to capability_proxy_cpu and the org's proxy CPU budget.
// LOADER caches the factory, so only the immutable org identity can live in
// its environment.
async function loadOrgHost(
	loader: WorkerLoader,
	orgId: string,
	analytics?: AnalyticsEngineDataset,
	loopbackExports?: UsageTailLoopback,
) {
	if (!orgId) {
		throw new OrgHostError({ stage: 'identity', kind: 'identity_mismatch' })
	}
	const startedAt = analytics ? performance.now() : 0
	let identityKind: PlatformHostEventKind = 'loader_error'
	let entry
	try {
		const mainModule = 'org-host.js'
		const workerOptions = {
			...createDynamicWorkerCompatibilityOptions(),
			mainModule,
			modules: { [mainModule]: __KODY_ORG_HOST_SOURCE__ },
		}
		const id = await createStableDynamicWorkerId({
			userId: orgId,
			storageContext: null,
			workerOptions,
		})
		const usageTail = loopbackExports?.DynamicWorkerUsageTail
		const loaderId = usageTail
			? `platform-${id}${orgHostUsageTailLoaderIdSuffix}`
			: `platform-${id}`
		const worker = loader.get(loaderId, () => ({
			...workerOptions,
			globalOutbound: null,
			env: { orgId },
			...(usageTail
				? {
						tails: [
							usageTail({
								props: {
									userId: orgId,
									workerId: 'org-host',
									capabilityProxyOrgHost: { route: 'org_host' },
								},
							}),
						],
					}
				: {}),
		}))
		entry = worker.getEntrypoint<OrgHost>('OrgHost')
		identityKind = 'rpc_error'
		// Check the cached factory before transferring a stream or redaction
		// values. A check inside redact alone happens after RPC deserialization.
		if ((await entry.identity()) !== orgId) {
			identityKind = 'identity_mismatch'
			throw new OrgHostError({ stage: 'identity', kind: 'identity_mismatch' })
		}
		identityKind = 'none'
	} catch (error) {
		const failureKind: OrgHostFailureKind =
			identityKind === 'identity_mismatch'
				? 'identity_mismatch'
				: identityKind === 'rpc_error'
					? 'rpc_error'
					: 'loader_error'
		throw sanitizeOrgHostError(error, 'identity', failureKind)
	} finally {
		if (analytics)
			recordPlatformHostEvent(analytics, 'identity', identityKind, startedAt)
	}
	function traceMethod<Args extends Array<unknown>, Result>(
		method: Exclude<OrgHostStage, 'identity'>,
		invoke: (...args: Args) => Promise<Result>,
		classifyResult?: (result: Result) => PlatformHostEventKind,
	) {
		return async (...args: Args) => {
			const startedAt = analytics ? performance.now() : 0
			let kind: PlatformHostEventKind = 'rpc_error'
			try {
				const result = await invoke(...args)
				kind = classifyResult?.(result) ?? 'none'
				return result
			} catch (error) {
				throw sanitizeOrgHostError(error, method, 'rpc_error')
			} finally {
				if (analytics)
					recordPlatformHostEvent(analytics, method, kind, startedAt)
			}
		}
	}
	return {
		orgId,
		inspectBatchQueries: traceMethod(
			'inspectBatchQueries',
			(
				queries: Array<string | null>,
			): Promise<ReturnType<OrgHost['inspectBatchQueries']>> =>
				entry.inspectBatchQueries(orgId, queries),
			(issues) =>
				issues.some((issue) => issue !== null) ? 'validation' : 'none',
		),
		inspectWorkflowParams: traceMethod(
			'inspectWorkflowParams',
			(
				params: Record<string, unknown>,
			): Promise<ReturnType<OrgHost['inspectWorkflowParams']>> =>
				entry.inspectWorkflowParams(orgId, params),
		),
		selectMcpTool: traceMethod(
			'selectMcpTool',
			(
				servers: Array<McpToolNames>,
				serverName: string,
				toolName: string,
			): Promise<ReturnType<OrgHost['selectMcpTool']>> =>
				entry.selectMcpTool(orgId, servers, serverName, toolName),
			(match) => (!match || match.toolIndex === -1 ? 'not_found' : 'none'),
		),
		inspectJsonAuthFailure: traceMethod(
			'inspectJsonAuthFailure',
			async (response: Response, rule: JsonAuthFailureRule) => {
				const landing = { url: response.url, redirected: response.redirected }
				const result = await entry.inspectJsonAuthFailure(orgId, response, rule)
				return {
					response: withLanding(
						sanitizeOrgHostResponseStream(
							result.response,
							'inspectJsonAuthFailure',
							analytics,
						),
						landing,
					),
					authFailure: result.authFailure,
				}
			},
			(result) => (result.authFailure ? 'auth_failure' : 'none'),
		),
		redact: traceMethod(
			'redact',
			async (response: Response, values: Array<string>) => {
				const result = await entry.redact(orgId, response, values, {
					url: response.url,
					redirected: response.redirected,
				})
				return withLanding(
					sanitizeOrgHostResponseStream(result.response, 'redact', analytics),
					result,
				)
			},
		),
		serialize: traceMethod(
			'serialize',
			async (response: Response) => {
				const result = await entry.serialize(orgId, response)
				return result
					? sanitizeOrgHostResponseStream(result, 'serialize', analytics)
					: null
			},
			(result) => (result === null ? 'body_too_large' : 'none'),
		),
	}
}

export type OrgHostClient = Awaited<ReturnType<typeof loadOrgHost>>

export function proxyOrgHost(
	loader: WorkerLoader,
	orgId: string,
	analytics?: AnalyticsEngineDataset,
	loopbackExports?: UsageTailLoopback,
) {
	// Only the origin Vite build serves the HTTP proxy. Sibling builds
	// also import the registry but do not ship this worker.
	return typeof __KODY_ORG_HOST_SOURCE__ === 'undefined'
		? undefined
		: loadOrgHost(loader, orgId, analytics, loopbackExports)
}

// A capability result (even a Response) must never become the HTTP response.
// Only the trusted encoder can opt into forwarding pre-serialized JSON.
export class EncodedProxyResult {
	readonly response: Response
	constructor(response: Response) {
		this.response = response
	}
}
