import {
	CLIENT_CAPABILITIES_META_KEY,
	ProtocolError,
	type McpServer,
	type ServerContext,
} from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { isFeatureEnabled } from '#worker/feature-flags/service.ts'
import { oauthGrantExists } from '#worker/oauth-grants.ts'
import { ApiError } from '#worker/open-api/errors.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	mcpWorkspaceField,
	resolveMcpCallWorkspace,
} from '../call-workspace.ts'
import { installMcpTasksAdapter } from './adapter.ts'
import {
	cancelMcpTaskWorkflow,
	startMcpExecuteTask,
	type StartMcpExecuteTaskInput,
} from './workflow.ts'
import {
	acknowledgeMcpTaskCancel,
	cancelMcpWorkflowTask,
	mcpTaskPollIntervalMs,
	mcpTaskTtlMs,
	readMcpTask,
	readMcpTaskWorkspace,
	type McpTaskGrant,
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

export type StartExecuteTask = (
	input: StartMcpExecuteTaskInput,
) => Promise<void>

export async function registerMcpTasks(input: {
	server: McpServer
	env: Env
	request: Request
	ctx: ExecutionContext
	parsedBody: unknown
	grant?: McpTaskGrant
	callerContext: McpCallerContext
}): Promise<StartExecuteTask | undefined> {
	const method = input.request.headers.get('Mcp-Method')
	const envelope = (input.parsedBody as { params?: { _meta?: unknown } } | null)
		?.params?._meta
	const wantsTask = method === 'tools/call' && declaresTasks(envelope)
	const isTaskRequest = method?.startsWith('tasks/') === true
	if (
		!input.grant ||
		!(method === 'server/discover' || wantsTask || isTaskRequest)
	)
		return
	const db = input.env.APP_DB
	const grant = input.grant
	const { callerContext } = input
	const boundOrgId = callerContext.request?.org.id
	if (!boundOrgId && !callerContext.orgRouting) return
	async function authorizedOrgId(taskId: string) {
		if (!callerContext.orgRouting) return boundOrgId
		const orgId = await readMcpTaskWorkspace(db, grant, taskId)
		if (!orgId) return
		const binding = await loadOrgBindingForOrg(db, grant.userId, orgId)
		if (!binding?.org.slug) return
		try {
			const routed = await resolveMcpCallWorkspace(
				input.env,
				callerContext,
				binding.org.slug,
			)
			if (routed.request?.org.id === orgId) return orgId
		} catch (error) {
			if (!(error instanceof ApiError)) throw error
		}
	}
	/** The workspace whose org override applies to this request. */
	async function flagOrgId() {
		if (!callerContext.orgRouting) return boundOrgId
		const params = (input.parsedBody as { params?: unknown } | null)?.params
		const call = z
			.object({
				arguments: z.object({
					org: mcpWorkspaceField,
					code: z.string().optional(),
				}),
			})
			.safeParse(params)
		if (!wantsTask || !call.success) return boundOrgId
		try {
			const routed = await resolveMcpCallWorkspace(
				input.env,
				callerContext,
				call.data.arguments.org,
				true,
				call.data.arguments.code,
			)
			return routed.request?.org.id
		} catch (error) {
			if (!(error instanceof ApiError)) throw error
			return boundOrgId
		}
	}
	// Primary reads, so a global disable or an opt-out applies at once.
	// Already-issued tasks remain pollable/cancellable after a personal opt-out
	// or workspace override removal so clients still receive terminal results
	// (such as an opt-out confirmation), while a global disable blocks all task
	// methods per ADR 0005.
	const selected = await runOnD1Primary(async () => {
		const user = await db
			.prepare(
				`SELECT id FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(grant.userId)
			.first<{ id: number }>()
		if (!user) return false
		if (isTaskRequest) {
			const globalRow = await db
				.prepare(`SELECT enabled FROM feature_flags WHERE key = ?`)
				.bind(flag)
				.first<{ enabled: number }>()
			return globalRow?.enabled !== 0
		}
		const orgId = await flagOrgId()
		return isFeatureEnabled(db, flag, user.id, orgId ? { orgId } : null)
	}).catch((error: unknown) => {
		reportHandledError('mcp-task-flag', error)
		return false
	})
	if (!selected) return

	if (!isTaskRequest) {
		input.server.server.registerCapabilities({
			extensions: { [mcpTasksExtensionId]: {} },
		})
	}
	if (wantsTask) recordTasksEvent(input.env, 'declared')
	const grantExists = () =>
		oauthGrantExists(input.env, grant.userId, grant.grantId)
	async function lookup(taskId: string, context: ServerContext) {
		if (!declaresTasks(context.mcpReq.envelope)) {
			throw new ProtocolError(-32021, 'Missing Required Client Capability', {
				extensions: [mcpTasksExtensionId],
			})
		}
		if (input.request.headers.get('Mcp-Name') !== taskId) {
			throw new ProtocolError(-32602, 'Invalid task ID')
		}
		const [task, liveGrant] = await Promise.all([
			runOnD1Primary(async () => {
				const orgId = await authorizedOrgId(taskId)
				if (!orgId) return
				const owner = { ...grant, orgId }
				const row = await readMcpTask(db, owner, taskId)
				if (row) return { row, owner }
			}),
			grantExists(),
		])
		if (!task || !liveGrant) throw new ProtocolError(-32602, 'Invalid task ID')
		return task
	}
	input.server.server.setRequestHandler(
		'tasks/get',
		taskSchema,
		async ({ taskId }, context) => {
			const { row } = await lookup(taskId, context)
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
			if (row.cancelled_at != null) {
				return { ...fields, status: 'cancelled', statusMessage: cancelStatus }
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
			const { owner } = await lookup(taskId, context)
			const cancelled = await runOnD1Primary(() =>
				cancelMcpWorkflowTask(db, owner, taskId),
			)
			if (cancelled)
				input.ctx.waitUntil(
					cancelMcpTaskWorkflow(input.env, cancelled).catch((error: unknown) =>
						reportHandledError('mcp-task-cancel-cleanup', error),
					),
				)
			else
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
	return async (work) => {
		const orgId = work.invocation.callerContext.request?.org.id
		if (!orgId) throw new Error('The MCP task caller is no longer authorized.')
		const row = await startMcpExecuteTask(input.env, { ...grant, orgId }, work)
		issued = { resultType: 'task', status: 'working', ...taskFields(row) }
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
			indexes: ['tasks'],
			blobs: [
				'tasks',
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
