/**
 * One round of a remote MCP call on a 2026-07-28 connection, in manual
 * multi-round-trip mode: the server's `input_required` answer comes back
 * to the caller instead of being answered by a handler in the hub.
 */
import type { CallToolResult } from '@modelcontextprotocol/client'
import type { McpResumeTarget } from './call-envelope.ts'

export type McpRemoteCallOutcome =
	| { kind: 'result'; result: unknown }
	| {
			kind: 'input_required'
			inputRequests: Record<string, unknown>
			requestState?: string
	  }
	| { kind: 'task'; task: McpRemoteTask }

export type McpRemoteTask = {
	taskId: string
	status: string
	statusMessage?: string
	pollIntervalMs?: number
	ttlMs?: number | null
	inputRequests?: Record<string, unknown>
	result?: unknown
	error?: { code?: number; message?: string }
}

type CallOptions = { allowInputRequired: true }

/** The parts of the SDK client this module needs. */
export type McpRemoteClient = {
	getProtocolEra?: () => 'legacy' | 'modern' | undefined
	getServerCapabilities?: () =>
		| { extensions?: Record<string, unknown> }
		| undefined
	callTool: (params: Record<string, unknown>, options?: CallOptions) => unknown
	getPrompt: (params: Record<string, unknown>, options?: CallOptions) => unknown
	readResource: (
		params: Record<string, unknown>,
		options?: CallOptions,
	) => unknown
}

export type McpRemoteTasks = {
	callTool: (
		params: Record<string, unknown>,
		options?: CallOptions,
	) => Promise<
		| { kind: 'task'; task: McpRemoteTask }
		| { kind: 'result'; result: CallToolResult }
	>
	get: (taskId: string) => Promise<McpRemoteTask>
	update: (
		taskId: string,
		inputResponses: Record<string, unknown>,
	) => Promise<void>
	cancel: (taskId: string) => Promise<void>
}

export const mcpTasksExtensionId = 'io.modelcontextprotocol/tasks'
export const mcpEventsExtensionId = 'io.modelcontextprotocol/events'

export function isModernMcpClient(client: McpRemoteClient | undefined) {
	return client?.getProtocolEra?.() === 'modern'
}

export function mcpServerDeclaresExtension(
	client: McpRemoteClient | undefined,
	extensionId: string,
) {
	if (!isModernMcpClient(client)) return false
	const extensions = client?.getServerCapabilities?.()?.extensions
	return !!extensions && extensionId in extensions
}

function readInputRequired(value: unknown): McpRemoteCallOutcome | null {
	if (!value || typeof value !== 'object') return null
	const record = value as {
		resultType?: unknown
		inputRequests?: unknown
		requestState?: unknown
	}
	if (record.resultType !== 'input_required') return null
	return {
		kind: 'input_required',
		inputRequests:
			record.inputRequests && typeof record.inputRequests === 'object'
				? (record.inputRequests as Record<string, unknown>)
				: {},
		...(typeof record.requestState === 'string'
			? { requestState: record.requestState }
			: {}),
	}
}

export async function runMcpRemoteCall(input: {
	client: McpRemoteClient
	tasks?: McpRemoteTasks | null
	target: McpResumeTarget
	args?: Record<string, unknown>
	inputResponses?: Record<string, unknown>
	requestState?: string
}): Promise<McpRemoteCallOutcome> {
	const retry = {
		...(input.inputResponses ? { inputResponses: input.inputResponses } : {}),
		...(input.requestState !== undefined
			? { requestState: input.requestState }
			: {}),
	}
	const options: CallOptions = { allowInputRequired: true }
	if (input.target.method === 'tools/call') {
		const params = {
			name: input.target.name,
			arguments: input.args ?? {},
			...retry,
		}
		if (input.tasks) {
			const outcome = await input.tasks.callTool(params, options)
			if (outcome.kind === 'task') return outcome
			return readInputRequired(outcome.result) ?? outcome
		}
		const result = await input.client.callTool(params, options)
		return readInputRequired(result) ?? { kind: 'result', result }
	}
	if (input.target.method === 'prompts/get') {
		const result = await input.client.getPrompt(
			{ name: input.target.name, arguments: input.args ?? {}, ...retry },
			options,
		)
		return readInputRequired(result) ?? { kind: 'result', result }
	}
	const result = await input.client.readResource(
		{ uri: input.target.name, ...retry },
		options,
	)
	return readInputRequired(result) ?? { kind: 'result', result }
}

export function isTerminalMcpTask(task: McpRemoteTask) {
	return (
		task.status === 'completed' ||
		task.status === 'failed' ||
		task.status === 'cancelled'
	)
}

/**
 * Polls a task until it settles, asks for input, or `timeoutMs` passes.
 * Returns the last snapshot either way; the caller decides what to say.
 */
export async function pollMcpTask(input: {
	tasks: McpRemoteTasks
	taskId: string
	timeoutMs: number
	first?: McpRemoteTask
	sleep?: (ms: number) => Promise<void>
	now?: () => number
}): Promise<McpRemoteTask> {
	const now = input.now ?? Date.now
	const sleep =
		input.sleep ??
		((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
	const deadline = now() + input.timeoutMs
	let task = input.first ?? (await input.tasks.get(input.taskId))
	while (
		!isTerminalMcpTask(task) &&
		task.status !== 'input_required' &&
		now() < deadline
	) {
		const wait = Math.min(
			Math.max(task.pollIntervalMs ?? 1000, 250),
			Math.max(deadline - now(), 0),
		)
		if (wait <= 0) break
		await sleep(wait)
		task = await input.tasks.get(input.taskId)
	}
	return task
}
