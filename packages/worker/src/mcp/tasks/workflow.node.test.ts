import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { createMcpCallerContext } from '#mcp/context.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { revokeOAuthGrant } from '#worker/oauth-grants.ts'
import { cancelMcpWorkflowTask } from './store.ts'
import {
	cancelMcpTaskWorkflow,
	cancelMcpTaskWorkflowsForAccountDeletion,
	dispatchMcpTaskWorkflow,
	startMcpExecuteTask,
	sweepExpiredMcpTaskWorkflows,
	type StartMcpExecuteTaskInput,
} from './workflow.ts'

const gate = vi.hoisted(() => ({
	order: [] as Array<string>,
	active: new Set<string>(),
	role: 'member' as string | null,
	dedicated: false,
	finishRun: vi.fn(async (_input: unknown) => true),
	refuse: false,
}))
vi.mock('#worker/entitlements/service.ts', () => ({
	assertWithinEntitlement: async () => {
		gate.order.push('entitlement')
		if (gate.refuse) throw new Error('workflow slot refused')
	},
}))
vi.mock('#worker/run-records/service.ts', () => ({
	finishRunRecord: gate.finishRun,
	reserveMcpTaskWorkflowSlot: async ({ id }: { id: string }) => {
		gate.order.push('reserve')
		const countBeforeReservation = gate.active.size
		gate.active.add(id)
		return { countBeforeReservation, inserted: true }
	},
	releaseMcpTaskWorkflowSlot: async ({ id }: { id: string }) => {
		gate.active.delete(id)
	},
}))
vi.mock('#worker/orgs/repo.ts', () => ({
	loadLiveOrgBindingForOrg: async () =>
		gate.role ? { org: { id: 'org', slug: 'org' }, role: gate.role } : null,
	loadOrgBindingsForSlugs: async () =>
		gate.dedicated
			? new Map()
			: new Map([
					['org', { org: { id: 'org', slug: 'org' }, role: gate.role }],
				]),
}))
vi.mock('#worker/authorization/authorize.ts', () => ({
	computeEffectivePermissions: async () => ({
		permissions: new Set(['execute']),
	}),
}))

const principal = {
	userId: 'person',
	orgId: 'org',
	clientId: 'client',
	grantId: 'grant',
}
const owner = ownerIdFromStored(principal.orgId)
const callerContext = createMcpCallerContext({
	source: { kind: 'mcp-oauth' },
	baseUrl: 'https://example.com',
	oauthClientId: principal.clientId,
	orgBinding: { org: { id: owner, slug: 'org' }, role: 'member' },
	user: {
		userId: personIdFromStored(principal.userId),
		email: 'person@example.com',
		displayName: 'Person',
	},
})
const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]).buffer
const data = new Uint8Array([0, 255, 16]).buffer

function fixture(sqlite: DatabaseSync) {
	sqlite.exec(`
		CREATE TABLE users (stable_user_id TEXT, deleted_at TEXT, deleting_at TEXT);
		INSERT INTO users VALUES ('person', NULL, NULL);
	`)
	sqlite.exec(
		readFileSync(
			new URL('../../../migrations/0381-mcp-tasks.sql', import.meta.url),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../../migrations/0382-mcp-task-dispatch-token.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	gate.order.length = 0
	gate.active.clear()
	gate.role = 'member'
	gate.dedicated = false
	gate.refuse = false
	gate.finishRun.mockClear()
	let grantLive = true
	const rows = () => sqlite.prepare('SELECT * FROM mcp_tasks').all()
	const created = vi.fn(async () => {
		gate.order.push('start')
		expect(rows().length).toBeGreaterThan(0)
	})
	const terminated = vi.fn(async () => {})
	const status = vi.fn(async () => ({ status: 'running' }))
	const objects = new Map<
		string,
		{ text: () => Promise<string>; customMetadata: { digest: string } }
	>()
	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		OAUTH_KV: { get: async () => (grantLive ? '{}' : null) },
		DYNAMIC_CALLABLE_WORKFLOWS: {
			create: created,
			get: async () => ({ terminate: terminated, status }),
		},
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
		REPO_SESSION_BLOBS: {
			put: async (
				key: string,
				text: string,
				options: {
					customMetadata: { digest: string }
					onlyIf: { etagDoesNotMatch: string }
				},
			) => {
				if (objects.has(key) && options.onlyIf.etagDoesNotMatch === '*')
					return null
				gate.order.push('artifact')
				objects.set(key, {
					text: async () => text,
					customMetadata: options.customMetadata,
				})
				return {}
			},
			get: async (key: string) => objects.get(key),
			delete: async (key: string) => {
				objects.delete(key)
			},
		},
	} as unknown as Env
	const charged = new Set<string>()
	const claimWorkerDay = vi.fn(async (id: string) => {
		gate.order.push('claim')
		const created = !charged.has(id)
		charged.add(id)
		return { created }
	})
	const input: StartMcpExecuteTaskInput = {
		invocation: {
			callerContext,
			args: { conversationId: 'conversation' },
			fleetEvidenceSource: 'unverified-canary',
			runRecord: {
				id: 'run',
				userId: owner,
				startedAt: new Date().toISOString(),
				persistence: 'eager',
				context: { surface: 'execute', name: null },
			},
		},
		ownerEmail: null,
		module: {
			wrapped: 'prepared wrapper',
			billingWorkerId: 'worker-day',
			dynamicDependencyPackageIds: [],
			bundle: {
				mainModule: 'main.js',
				modules: {
					'main.js': 'export default () => 1',
					'm.wasm': { wasm },
					'd.bin': { data },
				},
			},
		},
		attribution: {},
		claimWorkerDay,
		signal: new AbortController().signal,
	}
	return {
		env,
		input,
		created,
		terminated,
		charged,
		rows,
		objects,
		revoke: () => {
			grantLive = false
		},
	}
}

const terminal = {
	content: [],
	structuredContent: { conversationId: 'conversation', result: 'complete' },
}

test('reserves, claims, persists the exact binary artifact and fences workflow re-entry', async () => {
	using sqlite = new DatabaseSync(':memory:')
	const f = fixture(sqlite)
	const task = await startMcpExecuteTask(f.env, principal, f.input)
	expect(gate.order).toEqual([
		'reserve',
		'entitlement',
		'claim',
		'artifact',
		'start',
	])
	const run = vi.fn(async (invocation, module) => {
		expect(invocation.fleetEvidenceSource).toBe('unverified-canary')
		expect(module).toEqual(f.input.module)
		return terminal
	})
	await Promise.all([
		dispatchMcpTaskWorkflow(
			f.env,
			`mcp-task-${task.task_id}`,
			task.task_id,
			run,
		),
		dispatchMcpTaskWorkflow(
			f.env,
			`mcp-task-${task.task_id}`,
			task.task_id,
			run,
		),
	])
	expect(run).toHaveBeenCalledTimes(1)
	expect(f.input.claimWorkerDay).toHaveBeenCalledTimes(1)
	expect(f.rows()[0]?.['terminal_result']).toBe(JSON.stringify(terminal))
	expect(gate.active.size).toBe(0)
	await startMcpExecuteTask(f.env, principal, f.input)
	expect([...f.charged]).toEqual(['worker-day'])
})

test('releases the reserved slot for either gate refusal and failed startup', async () => {
	using sqlite = new DatabaseSync(':memory:')
	const f = fixture(sqlite)
	gate.refuse = true
	await expect(startMcpExecuteTask(f.env, principal, f.input)).rejects.toThrow(
		'workflow slot refused',
	)
	expect(f.input.claimWorkerDay).not.toHaveBeenCalled()
	gate.refuse = false
	await expect(
		startMcpExecuteTask(f.env, principal, {
			...f.input,
			claimWorkerDay: async () => {
				throw new Error('worker-day refused')
			},
		}),
	).rejects.toThrow('worker-day refused')
	f.created.mockRejectedValueOnce(new Error('start failed'))
	await expect(startMcpExecuteTask(f.env, principal, f.input)).rejects.toThrow(
		'start failed',
	)
	expect(gate.active.size).toBe(0)
	expect(f.rows()).toHaveLength(0)
	expect(f.objects.size).toBe(0)
})

test.each(['grant', 'membership'] as const)(
	'fails and releases its slot when live %s changed',
	async (check) => {
		using sqlite = new DatabaseSync(':memory:')
		const f = fixture(sqlite)
		const row = await startMcpExecuteTask(f.env, principal, f.input)
		if (check === 'grant') f.revoke()
		else gate.role = null
		const run = vi.fn(async () => terminal)
		await dispatchMcpTaskWorkflow(
			f.env,
			`mcp-task-${row.task_id}`,
			row.task_id,
			run,
			f.input.invocation.runRecord,
		)
		expect(run).not.toHaveBeenCalled()
		expect(f.rows()[0]?.['terminal_error']).toBeTruthy()
		expect(gate.finishRun).toHaveBeenCalledWith(
			expect.objectContaining({
				handle: f.input.invocation.runRecord,
				status: 'error',
				onlyIfRunning: true,
			}),
		)
		expect(gate.active.size).toBe(0)
	},
)

test('a queued multi-workspace task rechecks the live dedicated connection policy', async () => {
	using sqlite = new DatabaseSync(':memory:')
	const f = fixture(sqlite)
	const row = await startMcpExecuteTask(f.env, principal, {
		...f.input,
		invocation: {
			...f.input.invocation,
			callerContext: createMcpCallerContext({
				...callerContext,
				source: { kind: 'mcp-oauth' },
				orgRouting: { mode: 'all', pinnedSlug: 'org' },
			}),
		},
	})
	gate.dedicated = true
	const run = vi.fn(async () => terminal)
	await dispatchMcpTaskWorkflow(
		f.env,
		`mcp-task-${row.task_id}`,
		row.task_id,
		run,
	)
	expect(run).not.toHaveBeenCalled()
	expect(f.rows()[0]?.['terminal_error']).toBeTruthy()
})

test.each([
	['activation read', 'SELECT activated_at', false],
	['dispatch fence', 'UPDATE mcp_tasks SET dispatched_at', false],
	['dispatch fence response', 'UPDATE mcp_tasks SET dispatched_at', true],
] as const)(
	'finalizes and releases a task when the %s fails',
	async (_name, queryPrefix, commitBeforeThrow) => {
		using sqlite = new DatabaseSync(':memory:')
		const f = fixture(sqlite)
		const { task_id: id } = await startMcpExecuteTask(f.env, principal, f.input)
		const db = f.env.APP_DB
		const prepare = db.prepare.bind(db)
		const run = vi.fn(async () => terminal)
		const statementSpy = vi.spyOn(db, 'prepare').mockImplementation((query) => {
			const statement = prepare(query)
			if (!query.startsWith(queryPrefix)) return statement
			const bind = statement.bind.bind(statement)
			vi.spyOn(statement, 'bind').mockImplementation((...args) => {
				const bound = bind(...args)
				const first = bound.first.bind(bound)
				vi.spyOn(bound, 'first').mockImplementation(async () => {
					if (commitBeforeThrow) await first()
					throw new Error('task dispatch database failed')
				})
				return bound
			})
			return statement
		})
		try {
			await dispatchMcpTaskWorkflow(f.env, `mcp-task-${id}`, id, run)
		} finally {
			statementSpy.mockRestore()
		}
		expect(run).not.toHaveBeenCalled()
		expect(f.rows()[0]?.['terminal_error']).toBe(
			'The execute task could not be dispatched.',
		)
		expect(gate.active.size).toBe(0)
		await dispatchMcpTaskWorkflow(f.env, `mcp-task-${id}`, id, run)
		expect(run).not.toHaveBeenCalled()
	},
)

test('cancellation and mid-run expiry win against late results and release slots', async () => {
	using sqlite = new DatabaseSync(':memory:')
	const f = fixture(sqlite)
	const cancelled = await startMcpExecuteTask(f.env, principal, f.input)
	await dispatchMcpTaskWorkflow(
		f.env,
		`mcp-task-${cancelled.task_id}`,
		cancelled.task_id,
		async () => {
			const row = await cancelMcpWorkflowTask(
				f.env.APP_DB,
				principal,
				cancelled.task_id,
			)
			expect(row).toBeTruthy()
			await cancelMcpTaskWorkflow(f.env, row!)
			return terminal
		},
	)
	expect(f.rows()[0]?.['cancelled_at']).toBeTruthy()
	expect(f.rows()[0]?.['terminal_result']).toBeNull()
	expect(gate.active.size).toBe(0)
	const expiring = await startMcpExecuteTask(f.env, principal, f.input)
	const swept: Array<number> = []
	await dispatchMcpTaskWorkflow(
		f.env,
		`mcp-task-${expiring.task_id}`,
		expiring.task_id,
		async () => {
			const now = new Date(Math.max(expiring.expires_at, cancelled.expires_at))
			swept.push(await sweepExpiredMcpTaskWorkflows(f.env, now, 10))
			swept.push(await sweepExpiredMcpTaskWorkflows(f.env, now, 10))
			return terminal
		},
	)
	expect(swept).toEqual([2, 0])
	expect(f.rows()).toHaveLength(0)
	expect(f.objects.size).toBe(0)
	expect(f.terminated).toHaveBeenCalledTimes(3)
	expect(gate.active.size).toBe(0)
})

test.each(['completion', 'repeat cancel'] as const)(
	'holds the slot after a termination failure until %s',
	async (outcome) => {
		using sqlite = new DatabaseSync(':memory:')
		const f = fixture(sqlite)
		const { task_id: taskId } = await startMcpExecuteTask(
			f.env,
			principal,
			f.input,
		)
		f.terminated.mockRejectedValueOnce(new Error('termination unavailable'))
		const started = Promise.withResolvers<void>()
		const finished = Promise.withResolvers<CallToolResult>()
		const dispatch = dispatchMcpTaskWorkflow(
			f.env,
			`mcp-task-${taskId}`,
			taskId,
			() => {
				started.resolve()
				return finished.promise
			},
		)
		await started.promise
		const first = await cancelMcpWorkflowTask(f.env.APP_DB, principal, taskId)
		expect(first?.cancelled_at).toBeTruthy()
		await cancelMcpTaskWorkflow(f.env, first!)
		expect(gate.active.size).toBe(1)
		if (outcome === 'repeat cancel') {
			const repeated = await cancelMcpWorkflowTask(
				f.env.APP_DB,
				principal,
				taskId,
			)
			expect(repeated?.cancelled_at).toBe(first?.cancelled_at)
			await cancelMcpTaskWorkflow(f.env, repeated!)
			expect(gate.active.size).toBe(0)
			expect(f.terminated).toHaveBeenCalledTimes(2)
		}
		finished.resolve(terminal)
		await dispatch
		expect(gate.active.size).toBe(0)
		expect(f.rows()[0]?.['terminal_result']).toBeNull()
	},
)

test('account deletion fences new tasks and does not release a still-running task slot', async () => {
	using sqlite = new DatabaseSync(':memory:')
	const f = fixture(sqlite)
	const task = await startMcpExecuteTask(f.env, principal, f.input)
	const person = ownerIdFromStored(principal.userId)
	sqlite.exec("UPDATE users SET deleting_at = 'now'")
	await expect(startMcpExecuteTask(f.env, principal, f.input)).rejects.toThrow(
		'The issuing MCP grant is no longer available.',
	)
	expect(f.rows()).toHaveLength(1)
	f.terminated.mockRejectedValueOnce(new Error('termination unavailable'))
	await expect(
		cancelMcpTaskWorkflowsForAccountDeletion(f.env, person),
	).rejects.toThrow('termination unavailable')
	expect(f.rows()[0]?.['cancelled_at']).toBeTruthy()
	expect(gate.active.has(`mcp-task-${task.task_id}`)).toBe(true)
	await cancelMcpTaskWorkflowsForAccountDeletion(f.env, person)
	expect(gate.active.size).toBe(0)
})

test('OAuth revocation persists the Tasks fence before removing the provider grant', async () => {
	using sqlite = new DatabaseSync(':memory:')
	const f = fixture(sqlite)
	const revokeGrant = vi.fn(async () => {
		expect(
			sqlite.prepare('SELECT grant_id FROM mcp_tasks_revoked_grants').get(),
		).toEqual({ grant_id: principal.grantId })
		throw new Error('provider unavailable')
	})
	const helpers = { revokeGrant, listUserGrants: async () => ({ items: [] }) }
	await expect(
		revokeOAuthGrant(
			helpers,
			principal.grantId,
			principal.userId,
			f.env.APP_DB,
		),
	).rejects.toThrow('provider unavailable')
	await expect(startMcpExecuteTask(f.env, principal, f.input)).rejects.toThrow(
		'The issuing MCP grant is no longer available.',
	)
})
