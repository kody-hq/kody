import { measureRelease } from './release-timing.ts'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
	StreamableHTTPClientTransport,
	StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import {
	d1OverloadHeaderValue,
	transientOverloadHeader,
} from '@kody-internal/shared/d1-retry.ts'
import { readExecuteResult } from '../control-kody/mcp-tool-result.ts'

export const deploymentProbeResult = 'kody-deploy-probe-import-ok'
const probeTimeoutMs = 15_000
const correlationIdHeaders = ['x-correlation-id', 'x-request-id', 'cf-ray']
const safeCorrelationIdPattern = /^[A-Za-z0-9._:-]{1,64}$/

type ProbeConfig = {
	mcpOrigin: string
	apiOrigin: string
	apiOrg?: string
	mcpToken: string
	apiToken: string
	packageImport: string
}

type ProbePhase = 'connect' | 'request' | 'call' | 'parse'

type ProbeFailureCategory =
	| 'transient_d1_overload'
	| 'timeout'
	| 'http_error'
	| 'mcp_error'
	| 'invalid_response'
	| 'unexpected_result'
	| 'transport_error'

export type ProbeUnexpectedResultKind =
	| 'in_progress'
	| 'null'
	| 'string'
	| 'object'
	| 'other'

export type ProbeFailure = {
	lane: 'MCP execute' | 'public API execute'
	category: ProbeFailureCategory
	phase?: ProbePhase
	httpStatus?: number
	mcpErrorCode?: number
	resultKind?: ProbeUnexpectedResultKind
	correlationId?: string
	transientD1Overload: boolean
	retryAfterSeconds?: number
}

type ProbeFailureDetails = Omit<ProbeFailure, 'lane'>

function formatProbeFailure(failure: ProbeFailure) {
	const parts: Array<string> = []
	if (failure.phase) parts.push(failure.phase)
	parts.push(failure.category)
	if (failure.httpStatus !== undefined)
		parts.push(`status=${failure.httpStatus}`)
	if (failure.mcpErrorCode !== undefined)
		parts.push(`mcpCode=${failure.mcpErrorCode}`)
	if (failure.resultKind) parts.push(`result=${failure.resultKind}`)
	if (failure.correlationId)
		parts.push(`correlationId=${failure.correlationId}`)
	return `${failure.lane} (${parts.join(', ')})`
}

export class SavedPackageProbeError extends Error {
	readonly failures: ReadonlyArray<ProbeFailure>

	constructor(failures: ReadonlyArray<ProbeFailure>) {
		super(
			`Saved-package probe failed: ${failures.map(formatProbeFailure).join('; ')}.`,
		)
		this.failures = failures
	}
}

class TransientD1ProbeError extends Error {
	readonly retryAfterSeconds: number | undefined
	readonly correlationId: string | undefined
	readonly phase: ProbePhase | undefined

	constructor(
		retryAfterSeconds?: number,
		correlationId?: string,
		phase?: ProbePhase,
	) {
		super('Saved-package probe encountered transient D1 overload.')
		this.retryAfterSeconds = retryAfterSeconds
		this.correlationId = correlationId
		this.phase = phase
	}
}

class ProbeDiagnosticError extends Error {
	readonly details: ProbeFailureDetails

	constructor(details: ProbeFailureDetails) {
		super(`Saved-package probe failure (${details.category}).`)
		this.details = details
	}
}

function readCorrelationId(headers: Headers) {
	for (const name of correlationIdHeaders) {
		const value = headers.get(name)?.trim()
		if (value && safeCorrelationIdPattern.test(value)) return value
	}
	return undefined
}

function classifyUnexpectedResult(value: unknown): ProbeUnexpectedResultKind {
	if (value === null) return 'null'
	if (typeof value === 'string') return 'string'
	if (typeof value === 'object') {
		if (
			'inProgress' in value &&
			(value as { inProgress?: unknown }).inProgress === true
		) {
			return 'in_progress'
		}
		return 'object'
	}
	return 'other'
}

function isTimeoutError(error: unknown, signal: AbortSignal) {
	if (signal.aborted) return true
	if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
		return true
	}
	return (
		error instanceof Error &&
		(error.name === 'TimeoutError' || error.name === 'AbortError')
	)
}

function classifyProbeError(
	error: unknown,
	signal: AbortSignal,
	context: {
		phase?: ProbePhase
		httpStatus?: number
		correlationId?: string
	} = {},
): ProbeFailureDetails {
	if (error instanceof ProbeDiagnosticError) return error.details
	if (error instanceof TransientD1ProbeError) {
		return {
			category: 'transient_d1_overload',
			phase: error.phase ?? context.phase,
			httpStatus: 503,
			correlationId: error.correlationId ?? context.correlationId,
			transientD1Overload: true,
			retryAfterSeconds: error.retryAfterSeconds,
		}
	}
	const phase = context.phase
	const correlationId = context.correlationId
	if (error instanceof StreamableHTTPError) {
		const httpStatus =
			typeof error.code === 'number' && error.code >= 100 && error.code <= 599
				? error.code
				: context.httpStatus
		return {
			category: httpStatus !== undefined ? 'http_error' : 'invalid_response',
			phase,
			httpStatus,
			correlationId,
			transientD1Overload: false,
		}
	}
	if (error instanceof McpError) {
		return {
			category:
				error.code === ErrorCode.RequestTimeout ? 'timeout' : 'mcp_error',
			phase,
			httpStatus: context.httpStatus,
			mcpErrorCode: error.code,
			correlationId,
			transientD1Overload: false,
		}
	}
	if (isTimeoutError(error, signal)) {
		return {
			category: 'timeout',
			phase,
			httpStatus: context.httpStatus,
			correlationId,
			transientD1Overload: false,
		}
	}
	if (
		error instanceof SyntaxError ||
		(error instanceof Error && error.name === 'ZodError')
	) {
		return {
			category: 'invalid_response',
			phase,
			httpStatus: context.httpStatus,
			correlationId,
			transientD1Overload: false,
		}
	}
	if (phase === 'parse') {
		const isToolError =
			error instanceof Error &&
			(error.message.startsWith('MCP tool failed:') ||
				error.message.startsWith('execute failed:'))
		return {
			category: isToolError ? 'mcp_error' : 'invalid_response',
			phase,
			httpStatus: context.httpStatus,
			correlationId,
			transientD1Overload: false,
		}
	}
	if (context.httpStatus !== undefined) {
		return {
			category: 'http_error',
			phase,
			httpStatus: context.httpStatus,
			correlationId,
			transientD1Overload: false,
		}
	}
	return {
		category: 'transport_error',
		phase,
		correlationId,
		transientD1Overload: false,
	}
}

function checkD1Overload(
	response: Response,
	correlationId?: string,
	phase?: ProbePhase,
) {
	if (
		response.status !== 503 ||
		response.headers.get(transientOverloadHeader) !== d1OverloadHeaderValue
	)
		return
	const retryAfter = response.headers.get('Retry-After')
	const retryAfterSeconds =
		retryAfter && /^\d+$/.test(retryAfter)
			? Math.min(Number(retryAfter), 15)
			: undefined
	void response.body?.cancel().catch(() => {})
	throw new TransientD1ProbeError(retryAfterSeconds, correlationId, phase)
}

function isTrackedMcpPost(init?: RequestInit) {
	if ((init?.method ?? 'GET').toUpperCase() !== 'POST') return false
	if (typeof init?.body !== 'string') return true
	try {
		const parsed: unknown = JSON.parse(init.body)
		return !(
			parsed &&
			typeof parsed === 'object' &&
			'method' in parsed &&
			(parsed as { method?: unknown }).method === 'notifications/cancelled'
		)
	} catch {
		return true
	}
}

function validateOrigin(origin: string) {
	const resolved = new URL(origin)
	if (resolved.origin !== origin || resolved.protocol !== 'https:') {
		throw new Error(
			'Package probes need an explicitly configured HTTPS origin.',
		)
	}
	return resolved
}

async function readMcpProbe(
	input: ProbeConfig,
	code: string,
	signal: AbortSignal,
) {
	let phase: ProbePhase = 'connect'
	let lastHttpStatus: number | undefined
	let lastCorrelationId: string | undefined
	const client = new Client({
		name: 'kody-deploy-package-probe',
		version: '1.0.0',
	})
	const transport = new StreamableHTTPClientTransport(
		new URL('/mcp', input.mcpOrigin),
		{
			requestInit: {
				headers: { authorization: `Bearer ${input.mcpToken}` },
				redirect: 'error',
			},
			fetch: async (resource, init) => {
				const tracked = isTrackedMcpPost(init)
				if (tracked) {
					lastCorrelationId = undefined
					lastHttpStatus = undefined
				}
				const response = await fetch(resource, {
					...init,
					signal: init?.signal
						? AbortSignal.any([signal, init.signal])
						: signal,
				})
				if (tracked) {
					lastCorrelationId = readCorrelationId(response.headers)
					if (!response.ok) lastHttpStatus = response.status
					checkD1Overload(response, lastCorrelationId, phase)
				}
				return response
			},
		},
	)
	try {
		await client.connect(transport, { signal, timeout: probeTimeoutMs })
		phase = 'call'
		const toolResult = await client.callTool(
			{ name: 'execute', arguments: { code } },
			undefined,
			{ signal, timeout: probeTimeoutMs },
		)
		phase = 'parse'
		return readExecuteResult(toolResult)
	} catch (error) {
		throw new ProbeDiagnosticError(
			classifyProbeError(error, signal, {
				phase,
				httpStatus: lastHttpStatus,
				correlationId: lastCorrelationId,
			}),
		)
	} finally {
		if (transport.sessionId) {
			await transport.terminateSession().catch(() => {
				console.warn('Could not terminate the deployment probe MCP session.')
			})
		}
		await client.close()
	}
}

async function readApiProbe(
	input: ProbeConfig,
	code: string,
	signal: AbortSignal,
) {
	let phase: ProbePhase = 'request'
	let httpStatus: number | undefined
	let correlationId: string | undefined
	const url = new URL('/v1/execute', input.apiOrigin)
	if (input.apiOrg) url.searchParams.set('org', input.apiOrg)
	try {
		const response = await fetch(url, {
			method: 'POST',
			headers: {
				authorization: `Bearer ${input.apiToken}`,
				'content-type': 'application/json',
			},
			body: JSON.stringify({ code }),
			redirect: 'error',
			signal,
		})
		correlationId = readCorrelationId(response.headers)
		if (!response.ok) httpStatus = response.status
		checkD1Overload(response, correlationId, phase)
		if (!response.ok) {
			throw new ProbeDiagnosticError({
				category: 'http_error',
				phase,
				httpStatus: response.status,
				correlationId,
				transientD1Overload: false,
			})
		}
		phase = 'parse'
		return readExecuteResult(await response.json())
	} catch (error) {
		throw new ProbeDiagnosticError(
			classifyProbeError(error, signal, {
				phase,
				httpStatus,
				correlationId,
			}),
		)
	}
}

function validatePackageProbeConfig(input: ProbeConfig) {
	if (!input.mcpToken || !input.apiToken || input.mcpToken === input.apiToken) {
		throw new Error(
			'Package probes need separate MCP and scoped API credentials.',
		)
	}
	validateOrigin(input.mcpOrigin)
	validateOrigin(input.apiOrigin)
	if (
		!/^kody:@[a-z\d][a-z\d-]*\/[a-z\d][a-z\d-]*(?:\/[a-z\d][a-z\d-]*)*$/i.test(
			input.packageImport,
		)
	) {
		throw new Error('Package probes need a saved package import specifier.')
	}
}

export async function runPackageProbes(
	input: ProbeConfig,
	readers = { mcp: readMcpProbe, api: readApiProbe },
) {
	validatePackageProbeConfig(input)
	const code = `import probe from ${JSON.stringify(input.packageImport)}; export default async () => await probe()`
	const signal = AbortSignal.timeout(probeTimeoutMs)
	const outcomes = await Promise.allSettled(
		(['mcp', 'api'] as const).map(async (lane) =>
			measureRelease(
				`probe-${lane}`,
				() => readers[lane](input, code, signal),
				(value) => value === deploymentProbeResult,
			),
		),
	)
	const failures = (['MCP execute', 'public API execute'] as const).flatMap(
		(lane, index): Array<ProbeFailure> => {
			const result = outcomes[index]
			if (
				result?.status === 'fulfilled' &&
				result.value === deploymentProbeResult
			) {
				return []
			}
			if (result?.status === 'fulfilled') {
				return [
					{
						lane,
						category: 'unexpected_result',
						resultKind: classifyUnexpectedResult(result.value),
						transientD1Overload: false,
					},
				]
			}
			return [
				{
					lane,
					...classifyProbeError(result?.reason, signal),
				},
			]
		},
	)
	if (failures.length) {
		// Do not log upstream bodies or package names from the synthetic org.
		throw new SavedPackageProbeError(failures)
	}
}
