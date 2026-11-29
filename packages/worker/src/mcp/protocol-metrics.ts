/**
 * MCP protocol lane metrics.
 *
 * `/mcp` serves two lanes: the sessionful Durable Object `McpAgent` lane for
 * 2025-era protocol revisions ("legacy") and the stateless SDK v2 lane for
 * 2026-07-28+ revisions ("modern"). The legacy lane can only be retired once
 * real traffic stops using it, so every authenticated `/mcp` request records
 * one data point describing which lane served it, the protocol revision, the
 * JSON-RPC method, and the connecting client.
 * Remove when: MCP protocol metrics show no 2025-era lane traffic (legacy lane).
 *
 * Data points go to the `MCP_PROTOCOL_EVENTS` Analytics Engine dataset —
 * deliberately not the primary D1 database: the retirement readout is a pure
 * aggregate (no joins), and `writeDataPoint` is non-blocking so recording
 * stays off the request hot path. Without the binding (local dev, tests)
 * recording is a no-op. Recording never throws.
 *
 * Retirement readout (Analytics Engine SQL API; counts must be weighted by
 * `_sample_interval` because Analytics Engine samples at high volume):
 *
 * ```sql
 * SELECT blob1 AS lane, blob4 AS client_name, SUM(_sample_interval) AS requests
 * FROM kody_mcp_protocol_events
 * WHERE timestamp > NOW() - INTERVAL '30' DAY
 * GROUP BY lane, client_name
 * ORDER BY requests DESC
 * ```
 *
 * Package identity param readout (evidence for retiring the public MCP
 * `kody_id` input alias; blob8 is empty for non-`tools/call` traffic):
 *
 * ```sql
 * SELECT blob8 AS package_identity_param, SUM(_sample_interval) AS requests
 * FROM kody_mcp_protocol_events
 * WHERE timestamp > NOW() - INTERVAL '30' DAY
 *   AND blob2 = 'tools/call'
 *   AND blob8 != ''
 * GROUP BY package_identity_param
 * ORDER BY requests DESC
 * ```
 *
 * Weekly leftover gate for #3676 (removal waits until `kody_id` + `both` stay
 * under about 10 requests/week for two consecutive completed calendar weeks;
 * counts only):
 *
 * ```sql
 * SELECT
 *   toStartOfWeek(timestamp) AS week_start,
 *   SUM(_sample_interval) AS kody_id_calls
 * FROM kody_mcp_protocol_events
 * WHERE timestamp >= toStartOfWeek(NOW() - INTERVAL '28' DAY)
 *   AND timestamp < toStartOfWeek(NOW())
 *   AND blob2 = 'tools/call'
 *   AND blob8 IN ('kody_id', 'both')
 * GROUP BY week_start
 * ORDER BY week_start DESC
 * ```
 *
 * blob9 records `declared` when this request advertises MCP Events, else
 * empty. The client-support readout combines this signal with Events RPC
 * activity and subscriptions; an empty blob is not proof of no support.
 */

import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import type * as McpServerModule from '@modelcontextprotocol/server'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import { isolateMemo } from '#worker/isolate-memo.ts'

export type McpProtocolLane = 'legacy' | 'modern'

/**
 * How a `tools/call` identified a package (top-level or nested `target`).
 * Empty string for non-`tools/call` requests. Used as AE blob8 evidence for
 * retiring the public MCP `kody_id` input alias (#1909).
 */
export type McpPackageIdentityParam =
	| ''
	| 'kody_id'
	| 'package_id'
	| 'name'
	| 'both'
	| 'none'

/** AE blob9: whether the request's client capabilities declare MCP Events. */
export type McpEventsClientSupport = '' | 'declared'

export const mcpEventsExtensionId = 'io.modelcontextprotocol/events'

export type McpProtocolEventEnv = {
	MCP_PROTOCOL_EVENTS?: AnalyticsEngineDataset
}

export type McpProtocolClassification = {
	lane: McpProtocolLane
	/** JSON-RPC method for POSTs, `http:GET` / `http:DELETE` for session operations. */
	method: string
	/** Protocol revision claimed by the request (`_meta` envelope or negotiated header). */
	protocolVersion: string
	clientName: string
	clientVersion: string
	/**
	 * Package identity param used on `tools/call` (empty for other methods).
	 * See {@link McpPackageIdentityParam}.
	 */
	packageIdentityParam: McpPackageIdentityParam
	/** See {@link McpEventsClientSupport}. */
	eventsSupport: McpEventsClientSupport
	/**
	 * Parsed JSON body for POST requests, when parseable. Callers forward it
	 * to the stateless handler so the body is parsed at most once per request.
	 */
	parsedBody?: unknown
}

function readString(value: unknown): string {
	return typeof value === 'string' ? value : ''
}

function hasNonEmptyString(value: unknown, key: string): boolean {
	if (!isRecord(value)) return false
	const field = value[key]
	return typeof field === 'string' && field.trim().length > 0
}

/**
 * Classify which package-identity input a tools/call used. Nested `target`
 * covers repo tools that wrap package identity; nested `params` covers the MCP
 * `api` tool only (`arguments.params.kody_id`). `execute` also has a `params`
 * bag for arbitrary user-code input — that must not count as package-alias
 * use. `name` is counted only when it looks like a scoped package name
 * (`@scope/leaf`); bare names are usually plain repos or person names and are
 * not package-identity evidence.
 */
export function classifyMcpPackageIdentityParam(
	toolArguments: unknown,
	options?: { toolName?: string },
): McpPackageIdentityParam {
	const bags: Array<unknown> = [toolArguments]
	if (isRecord(toolArguments)) {
		if (isRecord(toolArguments['target'])) {
			bags.push(toolArguments['target'])
		}
		if (options?.toolName === 'api' && isRecord(toolArguments['params'])) {
			bags.push(toolArguments['params'])
		}
	}
	let hasKodyId = false
	let hasPackageId = false
	let hasScopedName = false
	for (const bag of bags) {
		// Count both snake_case and camelCase spellings. MCP / OpenAPI leftover
		// callers still send `kodyId` / `packageId` (webhookList, enablements,
		// credentials); omitting them under-counts the #3676 weekly gate.
		if (hasNonEmptyString(bag, 'kody_id') || hasNonEmptyString(bag, 'kodyId')) {
			hasKodyId = true
		}
		if (
			hasNonEmptyString(bag, 'package_id') ||
			hasNonEmptyString(bag, 'packageId')
		) {
			hasPackageId = true
		}
		if (hasNonEmptyString(bag, 'name')) {
			const name = isRecord(bag) ? readString(bag['name']).trim() : ''
			if (name.startsWith('@') && name.includes('/')) hasScopedName = true
		}
	}
	if (hasKodyId && hasPackageId) return 'both'
	if (hasKodyId) return 'kody_id'
	if (hasPackageId) return 'package_id'
	if (hasScopedName) return 'name'
	return 'none'
}

/**
 * Whether a capability object declares MCP Events as an object under
 * `events`, `experimental.events`, or the Events extension ID.
 */
export function classifyMcpEventsClientSupport(
	capabilities: unknown,
): McpEventsClientSupport {
	if (!isRecord(capabilities)) return ''
	const experimental = capabilities['experimental']
	const extensions = capabilities['extensions']
	const declared =
		isRecord(capabilities['events']) ||
		(isRecord(experimental) && isRecord(experimental['events'])) ||
		(isRecord(extensions) && isRecord(extensions[mcpEventsExtensionId]))
	return declared ? 'declared' : ''
}

/** First JSON-RPC message of a body (batch arrays classify by their first entry). */
function firstJsonRpcMessage(body: unknown): Record<string, unknown> | null {
	if (Array.isArray(body)) {
		const first = body.find(isRecord)
		return first ?? null
	}
	return isRecord(body) ? body : null
}

/**
 * `@modelcontextprotocol/server` builds the wire schemas for every protocol
 * revision when it evaluates, which is a large share of Worker startup CPU.
 * Every consumer on origin runs inside a request, so the module is loaded on
 * first use and cached for the isolate. Keep static imports of that package
 * off the startup path (see `docs/contributing/architecture/startup-budget.md`).
 */
// effect-migration: needs packages/worker/src/isolate-memo.ts:isolateMemo adapt the lazy Promise import to the Effect cache
const loadMcpServerModule: () => Effect.Effect<
	typeof McpServerModule,
	unknown
> = isolateMemo(() => import('@modelcontextprotocol/server'))

/** Use the SDK lane predicate and extract metrics from a clone of the request. */
export const classifyMcpProtocolRequest = Effect.fn(
	'mcp.classifyMcpProtocolRequest',
)(function* (
	request: Request,
): Effect.fn.Return<McpProtocolClassification, unknown> {
	const {
		CLIENT_CAPABILITIES_META_KEY,
		CLIENT_INFO_META_KEY,
		PROTOCOL_VERSION_META_KEY,
		isLegacyRequest,
	} = yield* loadMcpServerModule()
	// Empty or invalid JSON classifies legacy; the lane handler owns
	// the error response.
	// Remove when: MCP protocol metrics show no 2025-era lane traffic.
	const body =
		request.method === 'POST'
			? yield* outbound(
					'mcp.protocol.parseBody',
					() => request.clone().json<unknown>(),
					{
						timeout: 'Infinity',
					},
				).pipe(Effect.option)
			: null
	const hasParsedBody = body?._tag === 'Some'
	const parsedBody = hasParsedBody ? body.value : undefined
	const isLegacy = yield* outbound(
		'mcp.protocol.isLegacyRequest',
		() =>
			hasParsedBody
				? isLegacyRequest(request, parsedBody)
				: isLegacyRequest(request),
		{ timeout: 'Infinity' },
	).pipe(Effect.mapError(outboundCause))
	const lane: McpProtocolLane = isLegacy ? 'legacy' : 'modern'

	if (request.method !== 'POST') {
		return {
			lane,
			method: `http:${request.method}`,
			protocolVersion: readString(request.headers.get('mcp-protocol-version')),
			clientName: '',
			clientVersion: '',
			packageIdentityParam: '',
			eventsSupport: '',
		}
	}

	const message = firstJsonRpcMessage(parsedBody)
	const method = readString(message?.['method']) || 'unknown'
	const meta = isRecord(message?.['params'])
		? message['params']['_meta']
		: undefined
	const params = isRecord(message?.['params']) ? message['params'] : undefined

	// Modern requests carry the revision in the `_meta` envelope; legacy
	// requests send the negotiated `mcp-protocol-version` header (or name the
	// offered revision in the `initialize` params).
	// Remove when: MCP protocol metrics show no 2025-era lane traffic.
	const protocolVersion =
		(isRecord(meta) ? readString(meta[PROTOCOL_VERSION_META_KEY]) : '') ||
		readString(request.headers.get('mcp-protocol-version')) ||
		(method === 'initialize' ? readString(params?.['protocolVersion']) : '')

	const clientInfo = isRecord(meta)
		? meta[CLIENT_INFO_META_KEY]
		: method === 'initialize'
			? params?.['clientInfo']
			: undefined

	const eventsSupport =
		classifyMcpEventsClientSupport(
			isRecord(meta) ? meta[CLIENT_CAPABILITIES_META_KEY] : undefined,
		) ||
		(method === 'initialize'
			? classifyMcpEventsClientSupport(params?.['capabilities'])
			: '')

	const toolName =
		method === 'tools/call' && isRecord(params)
			? readString(params['name'])
			: ''
	const toolArguments =
		method === 'tools/call' && isRecord(params)
			? params['arguments']
			: undefined
	const packageIdentityParam =
		method === 'tools/call'
			? classifyMcpPackageIdentityParam(toolArguments, { toolName })
			: ''

	return {
		lane,
		method,
		protocolVersion,
		clientName: isRecord(clientInfo) ? readString(clientInfo['name']) : '',
		clientVersion: isRecord(clientInfo)
			? readString(clientInfo['version'])
			: '',
		packageIdentityParam,
		eventsSupport,
		...(hasParsedBody ? { parsedBody } : {}),
	}
})

/**
 * Record one lane data point. Non-blocking, never throws, no-op without the
 * Analytics Engine binding.
 */
export function recordMcpProtocolEvent(
	env: McpProtocolEventEnv,
	input: Omit<McpProtocolClassification, 'parsedBody'> & {
		userId?: string
		requestHost?: string
	},
): void {
	const write = Result.try({
		try: () =>
			env.MCP_PROTOCOL_EVENTS?.writeDataPoint({
				// Indexed by lane so Analytics Engine sampling stays independent
				// per lane and low-volume modern traffic is never drowned out.
				indexes: [input.lane],
				blobs: [
					input.lane,
					input.method,
					input.protocolVersion,
					input.clientName,
					input.clientVersion,
					input.userId ?? '',
					// blob7: request host, so domain migrations can measure which
					// users still connect through a legacy hostname.
					// Permanent: saved MCP client configs keep pointing at legacy app hosts, so those hosts keep serving.
					input.requestHost ?? '',
					// blob8: package identity param on tools/call (kody_id vs
					// package_id vs scoped name) for the public MCP param gate.
					input.packageIdentityParam,
					input.eventsSupport,
				],
				doubles: [1],
			}),
		catch: (error) => error,
	})
	if (Result.isFailure(write)) {
		console.warn('mcp-protocol-event-failed', write.failure)
	}
}
