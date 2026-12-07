import {
	CLIENT_CAPABILITIES_META_KEY,
	ProtocolError,
	type McpServer,
	type ServerContext,
} from '@modelcontextprotocol/server'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { oauthGrantExists } from '#worker/oauth-grants.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { installMcpTasksAdapter } from './adapter.ts'
import {
	acknowledgeMcpTaskCancel,
	createMcpTask,
	finalizeMcpTask,
	mcpTaskPollIntervalMs,
	mcpTaskTtlMs,
	readMcpTask,
	type McpTaskPrincipal,
	type McpTaskRow,
} from './store.ts'

const mcpTasksSpecPin = 'SEP-2663/2026-07-28'
export const mcpTasksExtensionId = 'io.modelcontextprotocol/tasks'
const flag = 'mcp-tasks'
const cancelStatus =
	'Cancellation was acknowledged. The execute run may continue.'
const taskSchema = { params: z.object({ taskId: z.string() }) }

function declaresTasks(envelope: unknown) {
	const capabilities = z
		.object({
			[CLIENT_CAPABILITIES_META_KEY]: z.object({
				extensions: z.object({
					[mcpTasksExtensionId]: z.record(z.string(), z.unknown()),
				}),
			}),
		})
		.safeParse(envelope)
	return capabilities.success
}

function taskFields(row: McpTaskRow) {
	return {
		taskId: row.task_id,
		createdAt: new Date(row.created_at).toISOString(),
		lastUpdatedAt: new Date(row.updated_at).toISOString(),
		ttlMs: mcpTaskTtlMs,
		pollIntervalMs: mcpTaskPollIntervalMs,
	}
}

export type OfferExecuteTask = (
	complete: () => Promise<CallToolResult>,
) => Promise<void>

export async function registerMcpTasks(input: {
	server: McpServer
	env: Env
	request: Request
	parsedBody: unknown
	principal?: McpTaskPrincipal
	waitUntil: (work: Promise<void>) => void
}): Promise<OfferExecuteTask | undefined> {
	const method = input.request.headers.get('Mcp-Method')
	const envelope = (input.parsedBody as { params?: { _meta?: unknown } } | null)
		?.params?._meta
	const wantsTask = method === 'tools/call' && declaresTasks(envelope)
	if (
		!input.principal ||
		!(method === 'server/discover' || wantsTask || method?.startsWith('tasks/'))
	)
		return
	const db = input.env.APP_DB
	// The shared flag resolver caches evaluations and gives user overrides
	// precedence over global off. This gate needs a fresh hard-off check.
	const selected = await runOnD1Primary(() =>
		db
			.prepare(
				`SELECT o.enabled FROM feature_flag_user_overrides o
			 JOIN users u ON u.id = o.user_id${andLiveDeletedAtSql('u')}
			 LEFT JOIN feature_flags f ON f.key = o.flag_key
			 WHERE o.flag_key = ? AND u.stable_user_id = ? AND o.enabled = 1
			   AND (f.enabled IS NULL OR f.enabled = 1)`,
			)
			.bind(flag, input.principal!.userId)
			.first(),
	).catch((error: unknown) => {
		reportHandledError('mcp-task-flag', error)
		return null
	})
	if (!selected) return

	input.server.server.registerCapabilities({
		extensions: { [mcpTasksExtensionId]: {} },
	})
	if (wantsTask) recordTasksEvent(input.env, 'declared')
	const owner = input.principal
	const grantExists = () =>
		oauthGrantExists(input.env, owner.userId, owner.grantId)
	async function lookup(taskId: string, context: ServerContext) {
		if (!declaresTasks(context.mcpReq.envelope)) {
			throw new ProtocolError(-32021, 'Missing Required Client Capability', {
				extensions: [mcpTasksExtensionId],
			})
		}
		if (input.request.headers.get('Mcp-Name') !== taskId) {
			throw new ProtocolError(-32602, 'Invalid task ID')
		}
		const [row, liveGrant] = await Promise.all([
			runOnD1Primary(() => readMcpTask(db, owner, taskId)),
			grantExists(),
		])
		if (!row || !liveGrant) throw new ProtocolError(-32602, 'Invalid task ID')
		return row
	}
	input.server.server.setRequestHandler(
		'tasks/get',
		taskSchema,
		async ({ taskId }, context) => {
			const row = await lookup(taskId, context)
			recordTasksEvent(input.env, 'poll')
			const fields = { resultType: 'complete' as const, ...taskFields(row) }
			if (row.terminal_result !== null) {
				recordTasksEvent(input.env, 'completed-poll')
				return {
					...fields,
					status: 'completed',
					result: JSON.parse(row.terminal_result),
				}
			}
			if (row.terminal_error !== null) {
				recordTasksEvent(input.env, 'failed-poll')
				return {
					...fields,
					status: 'failed',
					error: { code: -32603, message: row.terminal_error },
				}
			}
			return {
				...fields,
				status: 'working',
				...(row.cancel_acknowledged ? { statusMessage: cancelStatus } : {}),
			}
		},
	)
	input.server.server.setRequestHandler(
		'tasks/update',
		taskSchema,
		async ({ taskId }, context) => {
			if (!context.mcpReq.inputResponses) {
				throw new ProtocolError(-32602, 'Missing inputResponses')
			}
			await lookup(taskId, context)
			return { resultType: 'complete' }
		},
	)
	input.server.server.setRequestHandler(
		'tasks/cancel',
		taskSchema,
		async ({ taskId }, context) => {
			await lookup(taskId, context)
			await runOnD1Primary(() => acknowledgeMcpTaskCancel(db, owner, taskId))
			recordTasksEvent(input.env, 'cancel-acknowledged')
			return { resultType: 'complete' }
		},
	)

	if (!wantsTask) return
	let issued: Record<string, unknown> | undefined
	installMcpTasksAdapter(input.server, () => {
		if (issued) recordTasksEvent(input.env, 'issued')
		return issued
	})
	return async (complete) => {
		try {
			if (!(await grantExists())) return
			const row = await runOnD1Primary(() => createMcpTask(db, owner))
			if (!row) return
			issued = { resultType: 'task', status: 'working', ...taskFields(row) }
			input.waitUntil(
				complete()
					.catch((error: unknown) => {
						reportHandledError('mcp-task-complete', error)
						return undefined
					})
					.then((result) => finalizeMcpTask(db, row.task_id, result))
					.catch((error: unknown) =>
						reportHandledError('mcp-task-finalize', error),
					),
			)
		} catch (error) {
			reportHandledError('mcp-task-issue', error)
		}
	}
}

function recordTasksEvent(
	env: Env,
	outcome:
		| 'declared'
		| 'issued'
		| 'poll'
		| 'completed-poll'
		| 'failed-poll'
		| 'cancel-acknowledged',
) {
	try {
		env.MCP_PROTOCOL_EVENTS?.writeDataPoint({
			indexes: ['modern'],
			blobs: [
				'modern',
				'extension:tasks',
				mcpTasksSpecPin,
				'',
				'',
				'',
				'',
				'',
				'',
				outcome,
			],
			doubles: [1],
		})
	} catch (error) {
		reportHandledError('mcp-task-metrics', error)
	}
}
