import type { McpCallEnvelope } from './call-envelope.ts'

/** Who is asking. A package call carries its verified package id. */
export type McpHubCaller = { packageId: string | null }

export type McpHubResume = { resume?: string; responses?: unknown }

/**
 * Everything a caller can ask of a connected server besides a plain tool
 * call. `method` is what the audit row records.
 */
export type McpHubOperation =
	| { type: 'prompts.list' }
	| ({
			type: 'prompts.get'
			name: string
			args?: Record<string, unknown>
	  } & McpHubResume)
	| { type: 'resources.list'; cursor?: string }
	| { type: 'resources.templates' }
	| ({ type: 'resources.read'; uri: string } & McpHubResume)
	| { type: 'resources.watch'; uri: string; ttlMs?: number }
	| { type: 'resources.unwatch'; uri: string }
	| { type: 'changes.poll'; cursor?: string; waitMs?: number }
	| { type: 'tasks.get'; taskId: string }
	| { type: 'tasks.wait'; taskId: string; timeoutMs?: number }
	| { type: 'tasks.cancel'; taskId: string }
	| { type: 'events.list' }
	| {
			type: 'events.poll'
			name: string
			arguments?: Record<string, unknown>
			cursor?: string
	  }

export const mcpHubOperationMethods = {
	'prompts.list': 'prompts/list',
	'prompts.get': 'prompts/get',
	'resources.list': 'resources/list',
	'resources.templates': 'resources/templates/list',
	'resources.read': 'resources/read',
	'resources.watch': 'resources/subscribe',
	'resources.unwatch': 'resources/unsubscribe',
	'changes.poll': 'subscriptions/listen',
	'tasks.get': 'tasks/get',
	'tasks.wait': 'tasks/get',
	'tasks.cancel': 'tasks/cancel',
	'events.list': 'events/list',
	'events.poll': 'events/poll',
} as const satisfies Record<McpHubOperation['type'], string>

export type McpHubOperationMethod =
	| (typeof mcpHubOperationMethods)[McpHubOperation['type']]
	| 'tools/call'

export function isMcpHubOperationType(
	value: unknown,
): value is McpHubOperation['type'] {
	return typeof value === 'string' && value in mcpHubOperationMethods
}

export type McpHubOperationResult = McpCallEnvelope | Record<string, unknown>

/** URL-mode input pages are named, never linked, inside the hub. */
export const mcpInputUrlScheme = 'kody-mcp-input:'

export function mcpInputUrlPlaceholder(serverId: string, id: string) {
	return `${mcpInputUrlScheme}${serverId}/${id}`
}

export function parseMcpInputUrlPlaceholder(value: string) {
	if (!value.startsWith(mcpInputUrlScheme)) return null
	const [serverId, id] = value.slice(mcpInputUrlScheme.length).split('/')
	return serverId && id ? { serverId, id } : null
}

/** What the server accessor sends: a hub operation, or a resumed tool call. */
export type McpServerOperation =
	| McpHubOperation
	| ({
			type: 'tools.call'
			toolName: string
			args: Record<string, unknown>
	  } & McpHubResume)

export class McpToolsOnlyConnectionError extends Error {
	constructor() {
		super(
			'This connection is limited to chosen tools, so prompts, resources and events are not available on it.',
		)
		this.name = 'McpToolsOnlyConnectionError'
	}
}

export class McpFeatureUnavailableError extends Error {
	constructor(feature: 'tasks' | 'events') {
		super(`This server does not offer ${feature}.`)
		this.name = 'McpFeatureUnavailableError'
	}
}

export class McpTaskHandleError extends Error {
	constructor() {
		super(
			'That task is not available to this caller. It may have expired, or the connection was replaced.',
		)
		this.name = 'McpTaskHandleError'
	}
}
