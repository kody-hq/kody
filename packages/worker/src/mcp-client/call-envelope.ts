/**
 * What a caller sees when a remote MCP call is not finished: the server
 * needs input, or the work became a task. The shape is the same for
 * 2026-07-28 and 2025-era servers. The marker follows `__mcpContent`.
 */
export type McpCallInputRequest =
	| { mode: 'form'; message: string; requestedSchema: unknown }
	| { mode: 'url'; message: string; url: string }

export type McpCallTaskHandle = {
	id: string
	pollIntervalMs: number | null
	ttlMs: number | null
}

export type McpCallEnvelopeBody =
	| {
			status: 'input_required'
			requests: Record<string, McpCallInputRequest>
			resume: string
			task?: McpCallTaskHandle
	  }
	| { status: 'working'; task: McpCallTaskHandle }
	| { status: 'expired'; message: string }
	| { status: 'cancelled' | 'failed'; task: McpCallTaskHandle; message: string }

export type McpCallEnvelope = { __mcpCall: McpCallEnvelopeBody }

export function mcpCallEnvelope(body: McpCallEnvelopeBody): McpCallEnvelope {
	return { __mcpCall: body }
}

export function isMcpCallEnvelope(value: unknown): value is McpCallEnvelope {
	if (!value || typeof value !== 'object') return false
	const body = (value as { __mcpCall?: unknown }).__mcpCall
	return (
		!!body &&
		typeof body === 'object' &&
		typeof (body as { status?: unknown }).status === 'string'
	)
}

/** Which remote method a resume token continues. */
export type McpResumeTarget =
	| { method: 'tools/call'; name: string }
	| { method: 'prompts/get'; name: string }
	| { method: 'resources/read'; name: string }

/**
 * `state` wraps the server's `requestState` and needs no hub memory.
 * `parked` names a 2025-era request held open in this hub. `task` answers
 * a task that asked for input. `urls` are the stored URL-mode pages.
 */
export type McpResumeToken = {
	registration: string
	target: McpResumeTarget
	urls?: Array<string>
} & (
	| { kind: 'state'; requestState?: string }
	| { kind: 'parked'; parkId: string }
	| { kind: 'task'; taskId: string }
)

const resumeTokenPrefix = 'mcpr1.'

function toBase64Url(text: string) {
	const bytes = new TextEncoder().encode(text)
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(text: string) {
	const padded = text.replace(/-/g, '+').replace(/_/g, '/')
	const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
	const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
	return new TextDecoder().decode(bytes)
}

export function encodeMcpResumeToken(token: McpResumeToken) {
	return resumeTokenPrefix + toBase64Url(JSON.stringify(token))
}

export class McpResumeTokenError extends Error {
	constructor() {
		super(
			'This resume value is not valid for this connection. Start the call again.',
		)
		this.name = 'McpResumeTokenError'
	}
}

export function decodeMcpResumeToken(value: unknown): McpResumeToken {
	if (typeof value !== 'string' || !value.startsWith(resumeTokenPrefix)) {
		throw new McpResumeTokenError()
	}
	let parsed: unknown
	try {
		parsed = JSON.parse(fromBase64Url(value.slice(resumeTokenPrefix.length)))
	} catch {
		throw new McpResumeTokenError()
	}
	const token = parsed as Partial<McpResumeToken> | null
	const target = token?.target as Partial<McpResumeTarget> | undefined
	if (
		!token ||
		typeof token.registration !== 'string' ||
		!target ||
		typeof target.name !== 'string' ||
		!['tools/call', 'prompts/get', 'resources/read'].includes(
			String(target.method),
		) ||
		!['state', 'parked', 'task'].includes(String(token.kind))
	) {
		throw new McpResumeTokenError()
	}
	return token as McpResumeToken
}

/**
 * Sampling and roots are not offered. A server that embeds one in an
 * `input_required` answer gets a clear caller error instead of a hang.
 */
export class McpUnsupportedInputRequestError extends Error {
	constructor(method: string) {
		super(
			`The MCP server asked for "${method}", which Kody does not offer. Only elicitation is supported.`,
		)
		this.name = 'McpUnsupportedInputRequestError'
	}
}

type RawInputRequest = {
	method?: unknown
	params?: {
		mode?: unknown
		message?: unknown
		requestedSchema?: unknown
		url?: unknown
	}
}

/**
 * Turns the server's embedded requests into caller requests. URL-mode
 * requests go through `storeUrl`, which keeps the provider URL in the hub
 * and returns the Kody page a signed-in person opens.
 */
export async function toMcpCallInputRequests(
	inputRequests: Record<string, unknown>,
	storeUrl: (input: { url: string; message: string }) => Promise<{
		id: string
		pageUrl: string
	}>,
): Promise<{
	requests: Record<string, McpCallInputRequest>
	urls: Array<string>
}> {
	const requests: Record<string, McpCallInputRequest> = {}
	const urls: Array<string> = []
	for (const [key, value] of Object.entries(inputRequests)) {
		const request = (value ?? {}) as RawInputRequest
		const method =
			typeof request.method === 'string' ? request.method : 'unknown'
		if (method !== 'elicitation/create') {
			throw new McpUnsupportedInputRequestError(method)
		}
		const params = request.params ?? {}
		const message = typeof params.message === 'string' ? params.message : ''
		if (params.mode === 'url') {
			if (typeof params.url !== 'string') {
				throw new Error('The MCP server sent a URL request without a URL.')
			}
			const stored = await storeUrl({ url: params.url, message })
			urls.push(stored.id)
			requests[key] = { mode: 'url', message, url: stored.pageUrl }
			continue
		}
		requests[key] = {
			mode: 'form',
			message,
			requestedSchema: params.requestedSchema ?? {
				type: 'object',
				properties: {},
			},
		}
	}
	return { requests, urls }
}

/**
 * Caller answers, keyed like the requests. A bare object is taken as the
 * accepted form content, so `{ responses: { key: { name: 'x' } } }` works.
 */
export function toMcpInputResponses(
	responses: unknown,
): Record<string, { action: string; content?: unknown }> {
	if (!responses || typeof responses !== 'object' || Array.isArray(responses)) {
		throw new Error(
			'Pass responses as an object keyed like the requests you were given.',
		)
	}
	const result: Record<string, { action: string; content?: unknown }> = {}
	for (const [key, value] of Object.entries(responses)) {
		const record =
			value && typeof value === 'object' && !Array.isArray(value)
				? (value as Record<string, unknown>)
				: null
		const action = record?.action
		if (action === 'accept' || action === 'decline' || action === 'cancel') {
			result[key] =
				record?.content === undefined
					? { action }
					: { action, content: record.content }
			continue
		}
		result[key] = { action: 'accept', content: record ?? {} }
	}
	return result
}
