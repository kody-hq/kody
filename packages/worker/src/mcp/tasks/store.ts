import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export const mcpTaskTtlMs = 60 * 60 * 1000
export const mcpTaskPollIntervalMs = 5000
const maxTaskResultBytes = 1024 * 1024

export type McpTaskGrant = {
	grantId: string
	userId: string
	clientId: string
}

export type McpTaskPrincipal = McpTaskGrant & { orgId: string }

export type McpTaskRow = {
	task_id: string
	created_at: number
	updated_at: number
	cancel_acknowledged: number
	terminal_result: string | null
	terminal_error: string | null
	cancelled_at?: number | null
}

export function newMcpTaskId() {
	return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('')
}

const visibleTask =
	'task_id = ? AND grant_id = ? AND user_id = ? AND client_id = ? AND org_id = ? AND expires_at > ?'

export async function readMcpTaskWorkspace(
	db: D1Database,
	grant: McpTaskGrant,
	taskId: string,
) {
	const row = await db
		.prepare(
			`SELECT org_id FROM mcp_tasks
			 WHERE task_id = ? AND grant_id = ? AND user_id = ? AND client_id = ? AND expires_at > ?`,
		)
		.bind(taskId, grant.grantId, grant.userId, grant.clientId, Date.now())
		.first<{ org_id: string }>()
	return row?.org_id
}

export async function readMcpTask(
	db: D1Database,
	principal: McpTaskPrincipal,
	taskId: string,
) {
	return await db
		.prepare(
			`SELECT task_id, created_at, updated_at, cancel_acknowledged, terminal_result, terminal_error, cancelled_at
		 FROM mcp_tasks WHERE ${visibleTask} AND NOT EXISTS (
			SELECT 1 FROM mcp_tasks_revoked_grants r
			WHERE r.user_id = mcp_tasks.user_id AND r.grant_id = mcp_tasks.grant_id
		 )`,
		)
		.bind(
			taskId,
			principal.grantId,
			principal.userId,
			principal.clientId,
			principal.orgId,
			Date.now(),
		)
		.first<McpTaskRow>()
}

export async function acknowledgeMcpTaskCancel(
	db: D1Database,
	principal: McpTaskPrincipal,
	taskId: string,
) {
	const now = Date.now()
	return await db
		.prepare(
			`UPDATE mcp_tasks
		 SET cancel_acknowledged = 1,
		     updated_at = CASE WHEN cancel_acknowledged = 0 THEN ? ELSE updated_at END
		 WHERE ${visibleTask} AND terminal_result IS NULL AND terminal_error IS NULL`,
		)
		.bind(
			now,
			taskId,
			principal.grantId,
			principal.userId,
			principal.clientId,
			principal.orgId,
			now,
		)
		.run()
}

export async function finalizeMcpTask(
	db: D1Database,
	taskId: string,
	result?: CallToolResult,
) {
	let serialized = result ? JSON.stringify(result) : null
	let error = result
		? null
		: 'The execute result could not be retrieved. Do not assume the run stopped.'
	if (
		serialized &&
		new TextEncoder().encode(serialized).byteLength > maxTaskResultBytes
	) {
		serialized = null
		error =
			'The execute result exceeded the task response limit. Retry with the original idempotency key to inspect the run.'
	}
	const now = Date.now()
	const finalized = await db
		.prepare(
			`UPDATE mcp_tasks SET terminal_result = ?, terminal_error = ?, updated_at = ?
		 WHERE task_id = ? AND expires_at > ? AND terminal_result IS NULL AND terminal_error IS NULL
		   AND cancelled_at IS NULL`,
		)
		.bind(serialized, error, now, taskId, now)
		.run()
	return finalized.meta.changes > 0
}

export type McpWorkflowTaskRow = McpTaskRow & {
	user_id: string
	grant_id: string
	client_id: string
	org_id: string
	expires_at: number
	workflow_owner_id: string
	worker_day_id: string
	cancelled_at: number | null
	activated_at: number | null
}

export async function activateMcpWorkflowTask(db: D1Database, taskId: string) {
	const now = Date.now()
	return await db
		.prepare(
			'UPDATE mcp_tasks SET activated_at = ? WHERE task_id = ? AND expires_at > ? AND activated_at IS NULL AND cancelled_at IS NULL AND terminal_error IS NULL',
		)
		.bind(now, taskId, now)
		.run()
}

export async function readMcpWorkflowActivation(
	db: D1Database,
	taskId: string,
) {
	return await db
		.prepare(
			'SELECT activated_at FROM mcp_tasks WHERE task_id = ? AND expires_at > ? AND cancelled_at IS NULL',
		)
		.bind(taskId, Date.now())
		.first<Pick<McpWorkflowTaskRow, 'activated_at'>>()
}

export async function readCancelledUndispatchedMcpTask(
	db: D1Database,
	taskId: string,
) {
	return await db
		.prepare(
			`SELECT * FROM mcp_tasks WHERE task_id = ? AND worker_day_id IS NOT NULL
			  AND cancelled_at IS NOT NULL AND dispatched_at IS NULL`,
		)
		.bind(taskId)
		.first<McpWorkflowTaskRow>()
}

export async function isMcpTaskGrantRevoked(
	db: D1Database,
	userId: string,
	grantId: string,
) {
	return Boolean(
		await db
			.prepare(
				'SELECT 1 FROM mcp_tasks_revoked_grants WHERE user_id = ? AND grant_id = ?',
			)
			.bind(userId, grantId)
			.first(),
	)
}

export async function createMcpWorkflowTask(
	db: D1Database,
	principal: McpTaskPrincipal,
	input: { taskId: string; now: number; ownerId: string; workerDayId: string },
) {
	return await db
		.prepare(
			`INSERT INTO mcp_tasks (
			task_id, grant_id, user_id, client_id, org_id, created_at, updated_at,
			expires_at, workflow_owner_id, worker_day_id
		) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (
			SELECT 1 FROM mcp_tasks_revoked_grants WHERE user_id = ? AND grant_id = ? AND expires_at > ?
		) AND EXISTS (
			SELECT 1 FROM users WHERE stable_user_id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}
		) RETURNING *`,
		)
		.bind(
			input.taskId,
			principal.grantId,
			principal.userId,
			principal.clientId,
			principal.orgId,
			input.now,
			input.now,
			input.now + mcpTaskTtlMs,
			input.ownerId,
			input.workerDayId,
			principal.userId,
			principal.grantId,
			input.now,
			principal.userId,
		)
		.first<McpWorkflowTaskRow>()
}

export async function failMcpTaskBeforeDispatch(
	db: D1Database,
	taskId: string,
	dispatchToken: string,
) {
	const now = Date.now()
	return await db
		.prepare(
			`UPDATE mcp_tasks SET terminal_error = ?, updated_at = ?
		 WHERE task_id = ? AND worker_day_id IS NOT NULL AND expires_at > ?
		   AND (dispatched_at IS NULL OR dispatch_token = ?) AND cancelled_at IS NULL
		   AND terminal_result IS NULL AND terminal_error IS NULL
		 RETURNING *`,
		)
		.bind(
			'The execute task could not be dispatched.',
			now,
			taskId,
			now,
			dispatchToken,
		)
		.first<McpWorkflowTaskRow>()
}

export async function fenceMcpTaskDispatch(
	db: D1Database,
	taskId: string,
	dispatchToken: string,
) {
	const now = Date.now()
	return await db
		.prepare(
			`UPDATE mcp_tasks SET dispatched_at = ?, dispatch_token = ?
		 WHERE task_id = ? AND worker_day_id IS NOT NULL AND expires_at > ?
		   AND activated_at IS NOT NULL AND dispatched_at IS NULL AND cancelled_at IS NULL
		   AND terminal_result IS NULL AND terminal_error IS NULL
		 RETURNING *`,
		)
		.bind(now, dispatchToken, taskId, now)
		.first<McpWorkflowTaskRow>()
}

export async function cancelMcpWorkflowTask(
	db: D1Database,
	principal: McpTaskPrincipal,
	taskId: string,
) {
	const now = Date.now()
	return await db
		.prepare(
			`UPDATE mcp_tasks
		 SET cancelled_at = COALESCE(cancelled_at, ?),
		     updated_at = CASE WHEN cancelled_at IS NULL THEN ? ELSE updated_at END,
		     cancel_acknowledged = 1
		 WHERE ${visibleTask} AND worker_day_id IS NOT NULL
		   AND terminal_result IS NULL AND terminal_error IS NULL
		 RETURNING *`,
		)
		.bind(
			now,
			now,
			taskId,
			principal.grantId,
			principal.userId,
			principal.clientId,
			principal.orgId,
			now,
		)
		.first<McpWorkflowTaskRow>()
}

export async function invalidateMcpTasksForGrant(
	db: D1Database,
	userId: string,
	grantId: string,
) {
	await db.batch([
		db
			.prepare(
				`INSERT INTO mcp_tasks_revoked_grants (user_id, grant_id, expires_at) VALUES (?, ?, ?)
			 ON CONFLICT (user_id, grant_id) DO UPDATE SET expires_at = excluded.expires_at`,
			)
			.bind(userId, grantId, Date.now() + mcpTaskTtlMs),
		db
			.prepare(
				'DELETE FROM mcp_tasks WHERE user_id = ? AND grant_id = ? AND worker_day_id IS NULL',
			)
			.bind(userId, grantId),
	])
}

export async function pruneExpiredMcpTasks(
	db: D1Database,
	table: 'mcp_tasks' | 'mcp_tasks_revoked_grants',
	now: Date,
	batchSize: number,
) {
	const expired = await db
		.prepare(
			`DELETE FROM ${table} WHERE rowid IN (
			SELECT rowid FROM ${table} WHERE expires_at <= ?
			${table === 'mcp_tasks' ? 'AND worker_day_id IS NULL' : ''}
			ORDER BY expires_at LIMIT ?
		)`,
		)
		.bind(now.getTime(), batchSize)
		.run()
	return expired.meta.changes
}
