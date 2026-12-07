import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

export const mcpTaskTtlMs = 60 * 60 * 1000
export const mcpTaskPollIntervalMs = 5000
const maxTaskResultBytes = 1024 * 1024

export type McpTaskPrincipal = {
	grantId: string
	userId: string
	clientId: string
	orgId: string
}

export type McpTaskRow = {
	task_id: string
	created_at: number
	updated_at: number
	cancel_acknowledged: number
	terminal_result: string | null
	terminal_error: string | null
}

const visibleTask =
	'task_id = ? AND grant_id = ? AND user_id = ? AND client_id = ? AND org_id = ? AND expires_at > ?'

export async function createMcpTask(
	db: D1Database,
	principal: McpTaskPrincipal,
) {
	const taskId = Array.from(
		crypto.getRandomValues(new Uint8Array(16)),
		(byte) => byte.toString(16).padStart(2, '0'),
	).join('')
	const now = Date.now()
	return await db
		.prepare(
			`INSERT INTO mcp_tasks (task_id, grant_id, user_id, client_id, org_id, created_at, updated_at, expires_at)
		 SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (
			SELECT 1 FROM mcp_tasks_revoked_grants WHERE user_id = ? AND grant_id = ? AND expires_at > ?
		 ) RETURNING task_id, created_at, updated_at, cancel_acknowledged, terminal_result, terminal_error`,
		)
		.bind(
			taskId,
			principal.grantId,
			principal.userId,
			principal.clientId,
			principal.orgId,
			now,
			now,
			now + mcpTaskTtlMs,
			principal.userId,
			principal.grantId,
			now,
		)
		.first<McpTaskRow>()
}

export async function readMcpTask(
	db: D1Database,
	principal: McpTaskPrincipal,
	taskId: string,
) {
	return await db
		.prepare(
			`SELECT task_id, created_at, updated_at, cancel_acknowledged, terminal_result, terminal_error
		 FROM mcp_tasks WHERE ${visibleTask}`,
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
	await db
		.prepare(
			`UPDATE mcp_tasks SET terminal_result = ?, terminal_error = ?, updated_at = ?
		 WHERE task_id = ? AND expires_at > ? AND terminal_result IS NULL AND terminal_error IS NULL`,
		)
		.bind(serialized, error, now, taskId, now)
		.run()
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
			.prepare('DELETE FROM mcp_tasks WHERE user_id = ? AND grant_id = ?')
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
			SELECT rowid FROM ${table} WHERE expires_at <= ? ORDER BY expires_at LIMIT ?
		)`,
		)
		.bind(now.getTime(), batchSize)
		.run()
	return expired.meta.changes
}
