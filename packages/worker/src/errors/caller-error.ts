import { getErrorCauseChain } from '@kody-internal/shared/error-message.ts'
import type { RuntimeCallError } from '@kody-internal/shared/runtime-call-error.ts'

/**
 * A failure the caller can clear from the message alone: a missing or
 * conflicting argument, an id that does not resolve, a precondition the caller
 * has to undo first. Kody's MCP surface is agent-facing, so these are routine
 * conversation turns rather than defects — they stay on the `mcp-event` log
 * line and out of Sentry, where they open issues that look like platform bugs
 * and trip triage automation.
 */
export class McpCallerError extends Error {
	declare readonly code?: string
	/**
	 * Set when the refusal is a retryable conflict (another request holds the
	 * same work), so the Open API answers 409 with `Retry-After` instead of 400.
	 */
	readonly retryAfterSeconds: number | undefined
	constructor(
		message: string,
		options?: ErrorOptions & { retryAfterSeconds?: number; code?: string },
	) {
		super(message, options)
		this.name = mcpCallerErrorName
		this.retryAfterSeconds = options?.retryAfterSeconds
		if (options?.code !== undefined) {
			this.code = options.code
		}
	}
}

const mcpCallerErrorName = 'McpCallerError'

export function restoreMcpCallerError(wire: RuntimeCallError): McpCallerError {
	const error = new McpCallerError(wire.message, { code: wire.code })
	error.name = wire.name
	return error
}

export function serializeMcpCallerError(
	error: unknown,
): RuntimeCallError | undefined {
	if (
		!(error instanceof Error) ||
		(!(error instanceof McpCallerError) && error.name !== mcpCallerErrorName)
	) {
		return undefined
	}
	const code =
		'code' in error && typeof error.code === 'string' ? error.code : undefined
	return { name: error.name, message: error.message, ...(code ? { code } : {}) }
}

/**
 * Durable Object and service-binding RPC rebuilds a thrown McpCallerError as a
 * plain Error, and `enhanced_error_serialization` keeps its `name`, so a
 * refusal raised inside a RepoSession or publish isolate is still recognized.
 * Permanent: RPC does not carry the class across the boundary.
 */
export function isMcpCallerError(error: unknown) {
	return getErrorCauseChain(error).some(
		(entry) =>
			entry instanceof McpCallerError ||
			(entry instanceof Error && entry.name === mcpCallerErrorName),
	)
}
