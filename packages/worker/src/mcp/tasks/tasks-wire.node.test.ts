import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import {
	CLIENT_CAPABILITIES_META_KEY,
	PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server'
import { expect, test, vi } from 'vitest'
import { z } from 'zod'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { setSelfServeExperimentForUser } from '#worker/feature-flags/self-serve-experiments.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createOpenApiTestHarness } from '#worker/test-support/open-api-http.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { resolveMcpCallWorkspace } from '../call-workspace.ts'
import { createMcpCallerContext } from '../context.ts'
import type { McpRegistrationAgent } from '../mcp-registration-agent.ts'
import { handleStatelessMcpRequest } from '../stateless-lane.ts'
import { mcpTasksExtensionId } from './register-mcp-tasks.ts'
import {
	finalizeMcpTask,
	invalidateMcpTasksForGrant,
	type McpTaskPrincipal,
} from './store.ts'
import type * as WorkflowModule from './workflow.ts'

const results = vi.hoisted(() => ({
	final: {
		content: [{ type: 'text' as const, text: 'Result: useful output' }],
		structuredContent: {
			conversationId: 'conversation',
			result: { message: 'useful output' },
			logs: ['done'],
		},
	},
	follow: {
		content: [{ type: 'text' as const, text: 'Poll runGet' }],
		structuredContent: { conversationId: 'conversation', inProgress: true },
	},
	calls: 0,
	executeCaller: {} as unknown,
	finish: async () => {},
	terminate: async () => {},
}))
vi.mock('../assemble-mcp-server-instructions.ts', () => ({
	assembleMcpServerInstructionsForCaller: async () => undefined,
}))
vi.mock('../events/register-mcp-events.ts', () => ({
	registerMcpEvents: async () => false,
}))
vi.mock('../skills/register-package-skills.ts', () => ({
	registerPackageSkillsExtensionWhenEnabled: () => {},
}))
vi.mock('#worker/dynamic-worker-evaluation-budget.ts', () => ({
	runWithDynamicWorkerEvaluationBudget: (run: () => unknown) => run(),
}))
vi.mock('./workflow.ts', async (importOriginal) => ({
	...(await importOriginal<typeof WorkflowModule>()),
	cancelMcpTaskWorkflow: () => results.terminate(),
	startMcpExecuteTask: async (env: Env, principal: McpTaskPrincipal) => {
		const { createMcpWorkflowTask, newMcpTaskId } = await import('./store.ts')
		const row = await createMcpWorkflowTask(env.APP_DB, principal, {
			taskId: newMcpTaskId(),
			now: Date.now(),
			ownerId: principal.orgId,
			workerDayId: 'worker-day',
		})
		if (!row) throw new Error('The issuing MCP grant is no longer available.')
		results.finish = async () => {
			await finalizeMcpTask(env.APP_DB, row.task_id, results.final)
		}
		return row
	},
}))
vi.mock('../register-tools.ts', () => ({
	registerTools: async (agent: McpRegistrationAgent) => {
		agent.server.registerTool(
			'execute',
			{
				inputSchema: { slow: z.boolean(), invalid: z.boolean().optional() },
				outputSchema: {
					conversationId: z.string(),
					result: z.unknown().optional(),
					logs: z.array(z.string()).optional(),
					inProgress: z.boolean().optional(),
				},
			},
			async (args: { slow: boolean; invalid?: boolean }) => {
				results.calls++
				if (args.invalid)
					return { content: [], structuredContent: { undeclared: 'invalid' } }
				if (!args.slow) return results.final
				await agent.startExecuteTask?.({
					invocation: { callerContext: results.executeCaller },
				} as never)
				return results.follow
			},
		)
	},
}))

test('pinned SDK preserves task wire and ordinary execute output validation', async () => {
	using sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE users (id INTEGER PRIMARY KEY, stable_user_id TEXT, deleted_at TEXT, deleting_at TEXT, experiments_opt_in INTEGER, personal_org_id TEXT);
		CREATE TABLE orgs (id TEXT PRIMARY KEY, deleted_at TEXT, deleting_at TEXT, suspended_at TEXT);
		CREATE TABLE org_memberships (org_id TEXT, user_id TEXT, deleted_at TEXT, deleting_at TEXT);
		CREATE TABLE feature_flag_org_overrides (flag_key TEXT, org_id TEXT, enabled INTEGER);
		CREATE TABLE feature_flags (key TEXT PRIMARY KEY, enabled INTEGER, rollout_percent INTEGER, audience TEXT);
		CREATE TABLE feature_flag_user_overrides (flag_key TEXT, user_id INTEGER, enabled INTEGER);
		INSERT INTO users VALUES (1, 'user', NULL, NULL, 0, NULL);
	`)
	sqlite.exec(
		readFileSync(
			new URL('../../../migrations/0381-mcp-tasks.sql', import.meta.url),
			'utf8',
		),
	)
	const db = createD1FromSqlite(sqlite)
	const scope = { userId: 'user', clientId: 'client', orgId: 'org' }
	results.executeCaller = { request: { org: { id: scope.orgId } } }
	const grants = new Set(['grant:user:grant', 'grant:user:other'])
	const kv = { get: async (key: string) => (grants.has(key) ? '{}' : null) }
	const work: Array<Promise<unknown>> = []
	const points: Array<AnalyticsEngineDataPoint> = []
	async function rpc(
		method: string,
		params: Record<string, unknown> = {},
		options: { declare?: boolean; grant?: string; name?: string } = {},
	) {
		const body = {
			jsonrpc: '2.0',
			id: 1,
			method,
			params: {
				...params,
				_meta: {
					[PROTOCOL_VERSION_META_KEY]: '2026-07-28',
					[CLIENT_CAPABILITIES_META_KEY]:
						options.declare === false
							? {}
							: { extensions: { [mcpTasksExtensionId]: {} } },
				},
			},
		}
		const name = options.name ?? params.name ?? params.taskId
		const reply = await handleStatelessMcpRequest({
			request: new Request('http://localhost/mcp', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Accept: 'application/json, text/event-stream',
					'Mcp-Method': method,
					'Mcp-Protocol-Version': '2026-07-28',
					...(typeof name === 'string' && { 'Mcp-Name': name }),
				},
				body: JSON.stringify(body),
			}),
			parsedBody: body,
			env: {
				APP_DB: db,
				OAUTH_KV: kv,
				MCP_PROTOCOL_EVENTS: {
					writeDataPoint: (point: AnalyticsEngineDataPoint) =>
						points.push(point),
				},
			} as unknown as Env,
			ctx: {
				waitUntil: (promise: Promise<unknown>) => {
					work.push(promise)
				},
			} as unknown as ExecutionContext,
			callerContext: results.executeCaller as Parameters<
				typeof handleStatelessMcpRequest
			>[0]['callerContext'],
			taskGrant: {
				userId: scope.userId,
				clientId: scope.clientId,
				grantId: options.grant ?? 'grant',
			},
		})
		const wire = await reply.text()
		return JSON.parse(
			wire
				.split('\n')
				.find((entry) => entry.startsWith('data: '))
				?.slice(6) ?? wire,
		)
	}
	const execute = (
		args: { slow: boolean; invalid?: boolean },
		declare = true,
	) => rpc('tools/call', { name: 'execute', arguments: args }, { declare })
	expect(
		(await rpc('server/discover')).result.capabilities.extensions?.[
			mcpTasksExtensionId
		],
	).toBeUndefined()
	const flagOff = (await execute({ slow: true })).result
	expect(flagOff).toMatchObject({
		resultType: 'complete',
		...results.follow,
	})
	sqlite.exec(
		"INSERT INTO feature_flag_user_overrides VALUES ('mcp-tasks', 1, 1)",
	)
	expect(
		(await rpc('server/discover')).result.capabilities.extensions,
	).toMatchObject({ [mcpTasksExtensionId]: {} })
	const ordinary = (await execute({ slow: false })).result
	expect(JSON.stringify((await execute({ slow: true }, false)).result)).toBe(
		JSON.stringify(flagOff),
	)
	expect(ordinary).toMatchObject({ resultType: 'complete', ...results.final })
	expect((await execute({ slow: false, invalid: true })).result.isError).toBe(
		true,
	)
	expect((await execute({ slow: true }, false)).result).toMatchObject({
		resultType: 'complete',
		...results.follow,
	})
	const issued = (await execute({ slow: true })).result
	expect(
		issued,
		'SDK drift: the execute follow was not replaced by a bare CreateTaskResult',
	).toMatchObject({
		resultType: 'task',
		status: 'working',
		taskId: expect.stringMatching(/^[0-9a-f]{32}$/),
		ttlMs: 3_600_000,
		pollIntervalMs: 5000,
	})
	expect(issued).not.toHaveProperty('content')
	const task = { taskId: issued.taskId }
	const executions = results.calls
	const unauthorized = (await rpc('tasks/get', { taskId: 'unknown' })).error
	expect(unauthorized).toMatchObject({
		code: -32602,
		message: 'Invalid task ID',
	})
	expect((await rpc('tasks/get', task, { grant: 'other' })).error).toEqual(
		unauthorized,
	)
	expect((await rpc('tasks/get', task, { declare: false })).error.code).toBe(
		-32021,
	)
	consoleWarn.mockImplementation(() => {})
	expect((await rpc('tasks/get', task, { name: 'wrong' })).error.code).toBe(
		-32020,
	)
	expect(consoleWarn).toHaveBeenCalledWith(
		'mcp-stateless-lane-error',
		expect.anything(),
	)
	expect(
		(await rpc('tasks/update', { ...task, inputResponses: {} })).result,
	).toMatchObject({ resultType: 'complete' })
	await results.finish()
	await Promise.all(work)
	await finalizeMcpTask(db, issued.taskId, {
		content: [{ type: 'text', text: 'Must not overwrite' }],
	})
	const complete = (await rpc('tasks/get', task)).result
	expect(complete).toMatchObject({
		resultType: 'complete',
		status: 'completed',
		result: results.final,
	})
	expect(complete.result.structuredContent).toEqual(ordinary.structuredContent)
	expect(results.calls).toBe(executions)

	const cancelling = (
		await rpc('tools/call', { name: 'execute', arguments: { slow: true } })
	).result
	const terminate = Promise.withResolvers<void>()
	const terminateTask = vi.fn(() => terminate.promise)
	results.terminate = terminateTask
	expect(
		(await rpc('tasks/cancel', { taskId: cancelling.taskId })).result,
	).toMatchObject({
		resultType: 'complete',
	})
	expect(
		(await rpc('tasks/get', { taskId: cancelling.taskId })).result,
	).toMatchObject({
		status: 'cancelled',
		statusMessage: expect.stringContaining('may continue'),
	})
	expect(
		(await rpc('tasks/cancel', { taskId: cancelling.taskId })).result,
	).toMatchObject({
		resultType: 'complete',
	})
	expect(terminateTask).toHaveBeenCalledTimes(2)
	terminate.resolve()
	await Promise.all(work)
	expect(points).toContainEqual(
		expect.objectContaining({
			indexes: ['tasks'],
			blobs: expect.arrayContaining(['extension:tasks', 'cancel-acknowledged']),
		}),
	)
	sqlite.exec(
		"INSERT INTO feature_flags (key, enabled) VALUES ('mcp-tasks', 0)",
	)
	expect((await rpc('tasks/get', task)).error.code).toBe(-32601)
	expect((await rpc('tasks/cancel', task)).error.code).toBe(-32601)
	expect(
		(await rpc('tasks/update', { ...task, inputResponses: {} })).error.code,
	).toBe(-32601)
	expect((await rpc('tasks/result', task)).error.code).toBe(-32601)
	expect((await execute({ slow: true })).result).toMatchObject({
		resultType: 'complete',
		...results.follow,
	})
	sqlite.exec(
		'UPDATE feature_flags SET enabled = 1; UPDATE mcp_tasks SET expires_at = 0',
	)
	expect((await rpc('tasks/get', task)).error).toEqual(unauthorized)
	sqlite.exec('UPDATE mcp_tasks SET expires_at = 9999999999999')
	grants.delete('grant:user:grant')
	expect((await rpc('tasks/get', task)).error).toEqual(unauthorized)
	grants.add('grant:user:grant')
	await invalidateMcpTasksForGrant(db, scope.userId, 'grant')
	expect((await rpc('tasks/get', task)).error).toEqual(unauthorized)
	expect((await execute({ slow: true })).result).toMatchObject({
		resultType: 'complete',
		isError: true,
		content: [
			{ type: 'text', text: 'The issuing MCP grant is no longer available.' },
		],
	})
})

test.each(['user', 'org'] as const)(
	'ambiguous Tasks with a %s override use the execute workspace and check live access',
	async (override) => {
		const { sqlite, userId, env } = await createOpenApiTestHarness()
		sqlite.exec(`
		INSERT INTO orgs (id, slug, created_at, updated_at)
		VALUES ('task-team', 'task-team', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
	`)
		sqlite.exec(
			override === 'user'
				? `INSERT INTO feature_flag_user_overrides (flag_key, user_id, enabled)
				VALUES ('mcp-tasks', 1, 1)`
				: `INSERT INTO feature_flag_org_overrides (flag_key, org_id, enabled)
				VALUES ('mcp-tasks', 'task-team', 1)`,
		)
		sqlite
			.prepare(`
		INSERT INTO org_memberships (org_id, user_id, role, created_at)
		VALUES ('task-team', ?, 'member', CURRENT_TIMESTAMP)
	`)
			.run(userId)
		const callerContext = createMcpCallerContext({
			baseUrl: 'http://localhost',
			source: { kind: 'mcp-oauth' },
			user: {
				userId: personIdFromStored(userId),
				email: 'api-user@example.com',
				displayName: 'API User',
			},
			orgRouting: { mode: 'all' },
		})
		const taskEnv = {
			...env,
			OAUTH_KV: {
				get: async (key: string) =>
					key === `grant:${userId}:grant` ? '{}' : null,
			},
		} as unknown as Env
		expect(callerContext.request).toBeNull()
		results.executeCaller = await resolveMcpCallWorkspace(
			taskEnv,
			callerContext,
			'task-team',
		)
		async function rpc(
			method: string,
			params: Record<string, unknown> = {},
			name?: string,
		) {
			const body = {
				jsonrpc: '2.0',
				id: 1,
				method,
				params: {
					...params,
					_meta: {
						[PROTOCOL_VERSION_META_KEY]: '2026-07-28',
						[CLIENT_CAPABILITIES_META_KEY]: {
							extensions: { [mcpTasksExtensionId]: {} },
						},
					},
				},
			}
			const reply = await handleStatelessMcpRequest({
				request: new Request('http://localhost/mcp', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Accept: 'application/json, text/event-stream',
						'Mcp-Method': method,
						'Mcp-Protocol-Version': '2026-07-28',
						...(name && { 'Mcp-Name': name }),
					},
					body: JSON.stringify(body),
				}),
				parsedBody: body,
				env: taskEnv,
				ctx: { waitUntil() {} } as unknown as ExecutionContext,
				callerContext,
				taskGrant: { grantId: 'grant', userId, clientId: 'client' },
			})
			const wire = await reply.text()
			return JSON.parse(
				wire
					.split('\n')
					.find((line) => line.startsWith('data: '))
					?.slice(6) ?? wire,
			)
		}
		const discovered = async () =>
			(await rpc('server/discover')).result.capabilities.extensions?.[
				mcpTasksExtensionId
			]
		// Without a workspace on the request, only a user override applies.
		expect(await discovered()).toEqual(override === 'user' ? {} : undefined)
		const executeInTeam = () =>
			rpc(
				'tools/call',
				{ name: 'execute', arguments: { slow: true, org: 'task-team' } },
				'execute',
			)
		const { result: issued } = await executeInTeam()
		expect(issued).toMatchObject({ resultType: 'task', status: 'working' })
		const { taskId } = issued
		expect(
			sqlite
				.prepare('SELECT org_id FROM mcp_tasks WHERE task_id = ?')
				.get(taskId),
		).toMatchObject({ org_id: 'task-team' })
		expect((await rpc('tasks/get', { taskId }, taskId)).result).toMatchObject({
			status: 'working',
		})
		const { id } = sqlite
			.prepare('SELECT id FROM users WHERE stable_user_id = ?')
			.get(userId) as { id: number }
		await setSelfServeExperimentForUser(taskEnv.APP_DB, {
			userId: id,
			id: 'mcp-tasks',
			enabled: false,
		})
		// Personal opt-out stops advertising and issuing new tasks, while
		// already-issued tasks remain pollable so clients still get their result
		// (for example, the confirmation from an experimentSet opt-out run).
		expect(await discovered()).toBeUndefined()
		expect((await executeInTeam()).result.resultType).toBe('complete')
		await results.finish()
		expect((await rpc('tasks/get', { taskId }, taskId)).result).toMatchObject({
			resultType: 'complete',
			status: 'completed',
			result: results.final,
		})
		sqlite.exec(
			"UPDATE orgs SET require_dedicated_connection = 1 WHERE id = 'task-team'",
		)
		for (const method of ['tasks/get', 'tasks/cancel']) {
			expect((await rpc(method, { taskId }, taskId)).error).toMatchObject({
				code: -32602,
				message: 'Invalid task ID',
			})
		}
	},
)
