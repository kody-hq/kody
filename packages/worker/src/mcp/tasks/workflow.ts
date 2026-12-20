import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import type {
	McpCallerContext,
	McpCallerContextWire,
} from '@kody-internal/shared/chat.ts'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { createMcpCallerContext, toMcpCallerContextWire } from '#mcp/context.ts'
import type { ClaimWorkerDay } from '#mcp/executor.ts'
import type { PreparedExecuteTaskModule } from '#mcp/run-kody-registry.ts'
import type {
	ExecuteToolCallArgs,
	FleetEvidenceSource,
} from '#mcp/tools/execute.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { computeEffectivePermissions } from '#worker/authorization/authorize.ts'
import { assertWithinEntitlement } from '#worker/entitlements/service.ts'
import { oauthGrantExists } from '#worker/oauth-grants.ts'
import { readEffectiveOrgAccess } from '#worker/orgs/oauth-org-access-lifecycle.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { resolveCallOrg } from '#worker/orgs/resolve-call-org.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { terminalWorkflowStatusValues } from '#worker/package-runtime/workflow-statuses.ts'
import {
	finishRunRecord,
	releaseMcpTaskWorkflowSlot,
	reserveMcpTaskWorkflowSlot,
} from '#worker/run-records/service.ts'
import type { RunRecordHandle } from '#worker/run-records/types.ts'
import {
	deleteMcpTaskArtifact,
	readMcpTaskArtifact,
	writeMcpTaskArtifact,
} from './artifact.ts'
import {
	activateMcpWorkflowTask,
	createMcpWorkflowTask,
	failMcpTaskBeforeDispatch,
	fenceMcpTaskDispatch,
	finalizeMcpTask,
	isMcpTaskGrantRevoked,
	mcpTaskTtlMs,
	newMcpTaskId,
	readCancelledUndispatchedMcpTask,
	readMcpWorkflowActivation,
	type McpTaskPrincipal,
	type McpWorkflowTaskRow,
} from './store.ts'

export type McpTaskWorkflowPayload = {
	sourceType: 'mcp-task'
	taskId: string
	runRecord?: RunRecordHandle
}

type TaskInvocation = {
	callerContext: McpCallerContext
	args: ExecuteToolCallArgs
	fleetEvidenceSource?: FleetEvidenceSource | undefined
	runRecord: RunRecordHandle
	workerDayCreated: boolean
	permissionHash: string
}
type StoredInvocation = Omit<TaskInvocation, 'callerContext'> & {
	callerContext: McpCallerContextWire
	scopes: NonNullable<McpCallerContext['request']>['credential']['scopes']
}

type CleanupEnv = Pick<
	Env,
	'APP_DB' | 'RUN_LOG' | 'REPO_SESSION_BLOBS' | 'DYNAMIC_CALLABLE_WORKFLOWS'
>

export type StartMcpExecuteTaskInput = {
	invocation: Omit<TaskInvocation, 'workerDayCreated' | 'permissionHash'>
	ownerEmail: string | null
	module: PreparedExecuteTaskModule
	attribution: Parameters<ClaimWorkerDay>[1]
	claimWorkerDay: ClaimWorkerDay
	signal: AbortSignal
	onWorkflowDispatch?: () => void
}

function workflowId(taskId: string) {
	return `mcp-task-${taskId}`
}

async function taskPermissionHash(
	env: Env,
	request: NonNullable<McpCallerContext['request']>,
) {
	const permissions = await computeEffectivePermissions({ env, request })
	const json = JSON.stringify(permissions, (_key, value: unknown) => {
		if (value instanceof Set) return [...value].sort()
		if (value instanceof Map) return Object.fromEntries(value)
		return value
	})
	return await sha256Hex(canonicalJsonStringify(JSON.parse(json)))
}

function artifactRef(task: McpWorkflowTaskRow) {
	return {
		taskId: task.task_id,
		workerDayId: task.worker_day_id,
		expiresAt: task.expires_at,
	}
}

export async function startMcpExecuteTask(
	env: Env,
	principal: McpTaskPrincipal,
	input: StartMcpExecuteTaskInput,
) {
	const taskId = newMcpTaskId()
	const id = workflowId(taskId)
	const userId = input.invocation.runRecord.userId
	const now = Date.now()
	let row: McpWorkflowTaskRow | null = null
	const request = input.invocation.callerContext.request
	if (
		!request?.membership ||
		request.actor?.userId !== principal.userId ||
		request.org.id !== principal.orgId
	) {
		throw new Error('The MCP task caller is no longer authorized.')
	}
	const permissionHash = await taskPermissionHash(env, request)
	input.signal.throwIfAborted()
	if (!(await oauthGrantExists(env, principal.userId, principal.grantId))) {
		throw new Error('The issuing MCP grant is no longer available.')
	}
	try {
		const reservation = await reserveMcpTaskWorkflowSlot({
			env,
			userId,
			id,
			expiresAt: now + mcpTaskTtlMs,
		})
		if (!reservation.inserted)
			throw new Error('Could not reserve an MCP task workflow.')
		await assertWithinEntitlement({
			db: env.APP_DB,
			userId,
			email: input.ownerEmail,
			resource: 'concurrent_workflows',
			getCurrent: async () => reservation.countBeforeReservation,
		})
		input.signal.throwIfAborted()
		const claim = await input.claimWorkerDay(
			input.module.billingWorkerId,
			input.attribution,
		)
		input.signal.throwIfAborted()
		row = await runOnD1Primary(() =>
			createMcpWorkflowTask(env.APP_DB, principal, {
				taskId,
				now,
				ownerId: userId,
				workerDayId: input.module.billingWorkerId,
			}),
		)
		if (!row) throw new Error('The issuing MCP grant is no longer available.')
		await writeMcpTaskArtifact(env, artifactRef(row), input.module, {
			...input.invocation,
			callerContext: toMcpCallerContextWire(input.invocation.callerContext),
			scopes: request.credential.scopes,
			workerDayCreated: claim.created,
			permissionHash,
		} satisfies StoredInvocation)
		input.signal.throwIfAborted()
		input.onWorkflowDispatch?.()
		await env.DYNAMIC_CALLABLE_WORKFLOWS.create({
			id,
			params: {
				sourceType: 'mcp-task',
				taskId,
				runRecord: input.invocation.runRecord,
			} satisfies McpTaskWorkflowPayload,
		})
		const activated = await runOnD1Primary(() =>
			activateMcpWorkflowTask(env.APP_DB, taskId),
		)
		if (!activated.meta.changes)
			throw new Error('Could not activate the MCP task workflow.')
		return row
	} catch (error) {
		const rollbacks = await Promise.allSettled([
			releaseMcpTaskWorkflowSlot({ env, userId, id }),
			row ? discardMcpWorkflowTask(env, row) : Promise.resolve(),
		])
		for (const rollback of rollbacks) {
			if (rollback.status === 'rejected')
				reportHandledError('mcp-task-workflow-rollback', rollback.reason)
		}
		throw error
	}
}

async function discardMcpWorkflowTask(
	env: CleanupEnv,
	row: McpWorkflowTaskRow,
) {
	await runOnD1Primary(() =>
		env.APP_DB.prepare('DELETE FROM mcp_tasks WHERE task_id = ?')
			.bind(row.task_id)
			.run(),
	)
	await deleteMcpTaskArtifact(env, artifactRef(row))
}

async function releaseTaskSlot(env: CleanupEnv, row: McpWorkflowTaskRow) {
	await releaseMcpTaskWorkflowSlot({
		env,
		userId: ownerIdFromStored(row.workflow_owner_id),
		id: workflowId(row.task_id),
	})
}

async function stopTaskWorkflow(env: CleanupEnv, taskId: string) {
	let instance: WorkflowInstance
	try {
		instance = await env.DYNAMIC_CALLABLE_WORKFLOWS.get(workflowId(taskId))
	} catch (error) {
		if (
			error instanceof Error &&
			(/does not exist|not found|not_found|404/i.test(error.message) ||
				('code' in error && error.code === 404))
		)
			return
		throw error
	}
	try {
		await instance.terminate()
	} catch (error) {
		const status = await instance.status().catch((statusError: unknown) => {
			reportHandledError('mcp-task-workflow-status', statusError)
			return null
		})
		if (!terminalWorkflowStatusValues.some((value) => value === status?.status))
			throw error
	}
}

export async function cancelMcpTaskWorkflow(
	env: CleanupEnv,
	row: McpWorkflowTaskRow,
) {
	try {
		await stopTaskWorkflow(env, row.task_id)
	} catch (error) {
		reportHandledError('mcp-task-workflow-terminate', error)
		return
	}
	await releaseTaskSlot(env, row)
}

export async function cancelMcpTaskWorkflowsForAccountDeletion(
	env: CleanupEnv,
	userId: OwnerId,
) {
	const tasks = await runOnD1Primary(() =>
		env.APP_DB.prepare(
			`UPDATE mcp_tasks
			 SET cancelled_at = COALESCE(cancelled_at, ?)
			 WHERE (user_id = ? OR workflow_owner_id = ?) AND worker_day_id IS NOT NULL
			   AND terminal_result IS NULL AND terminal_error IS NULL
			 RETURNING *`,
		)
			.bind(Date.now(), userId, userId)
			.all<McpWorkflowTaskRow>(),
	)
	for (const row of tasks.results) {
		await stopTaskWorkflow(env, row.task_id)
		await releaseTaskSlot(env, row)
	}
}

export async function sweepExpiredMcpTaskWorkflows(
	env: CleanupEnv,
	now: Date,
	limit: number,
) {
	const expired = await runOnD1Primary(() =>
		env.APP_DB.prepare(
			'SELECT * FROM mcp_tasks WHERE worker_day_id IS NOT NULL AND expires_at <= ? ORDER BY expires_at LIMIT ?',
		)
			.bind(now.getTime(), limit)
			.all<McpWorkflowTaskRow>(),
	)
	for (const row of expired.results) {
		const stopped = await runOnD1Primary(() =>
			env.APP_DB.prepare(
				'UPDATE mcp_tasks SET cancelled_at = ?, updated_at = ? WHERE task_id = ? AND expires_at <= ? AND cancelled_at IS NULL AND terminal_result IS NULL AND terminal_error IS NULL',
			)
				.bind(now.getTime(), now.getTime(), row.task_id, now.getTime())
				.run(),
		)
		if (stopped.meta.changes || row.cancelled_at !== null)
			await stopTaskWorkflow(env, row.task_id).catch((error: unknown) =>
				reportHandledError('mcp-task-workflow-terminate', error),
			)
		await releaseTaskSlot(env, row)
		await discardMcpWorkflowTask(env, row)
	}
	return expired.results.length
}

export async function dispatchMcpTaskWorkflow(
	env: Env,
	instanceId: string,
	taskId: string,
	run: (
		input: TaskInvocation,
		module: PreparedExecuteTaskModule,
	) => Promise<CallToolResult>,
	runRecord?: RunRecordHandle,
) {
	if (instanceId !== workflowId(taskId) || !/^[0-9a-f]{32}$/.test(taskId)) {
		throw new Error('Invalid MCP task workflow.')
	}
	const dispatchToken = crypto.randomUUID()
	let row: McpWorkflowTaskRow | null = null
	const readCancelledBeforeDispatch = () =>
		runOnD1Primary(() => readCancelledUndispatchedMcpTask(env.APP_DB, taskId))
	try {
		const activationDeadline = Date.now() + 20_000
		while (true) {
			const activation = await runOnD1Primary(() =>
				readMcpWorkflowActivation(env.APP_DB, taskId),
			)
			if (!activation) {
				row = await readCancelledBeforeDispatch()
				return
			}
			if (activation.activated_at !== null) break
			if (Date.now() >= activationDeadline) return
			await scheduler.wait(500)
		}
		row = await runOnD1Primary(() =>
			fenceMcpTaskDispatch(env.APP_DB, taskId, dispatchToken),
		)
		if (!row) {
			row = await readCancelledBeforeDispatch()
			return
		}
		const task = row
		const [grant, binding, revoked] = await Promise.all([
			oauthGrantExists(env, task.user_id, task.grant_id),
			runOnD1Primary(() =>
				loadLiveOrgBindingForOrg(env.APP_DB, task.user_id, task.org_id),
			),
			runOnD1Primary(() =>
				isMcpTaskGrantRevoked(env.APP_DB, task.user_id, task.grant_id),
			),
		])
		if (!grant || revoked || !binding?.role)
			throw new Error('MCP task authorization changed.')
		const { module, invocation } = await readMcpTaskArtifact<StoredInvocation>(
			env,
			artifactRef(row),
		)
		const routing = invocation.callerContext.orgRouting
		if (routing) {
			const live = await runOnD1Primary(async () => {
				const claim = await readEffectiveOrgAccess(env.APP_DB, task.user_id, {
					orgAccess: routing,
					orgAccessVersion: routing.version,
				})
				if (!claim) return false
				const resolved = await resolveCallOrg({
					db: env.APP_DB,
					personId: task.user_id,
					claim,
					pinnedSlug: routing.pinnedSlug,
					explicitOrg: binding.org.slug,
				})
				return (
					'binding' in resolved &&
					resolved.binding.org.id === binding.org.id &&
					resolved.binding.role === binding.role
				)
			})
			if (!live) throw new Error('MCP task authorization changed.')
		}
		const callerContext = createMcpCallerContext({
			...invocation.callerContext,
			source: { kind: 'mcp-oauth' },
			scopes: invocation.scopes,
			orgBinding: binding,
		})
		const request = callerContext.request
		if (
			request?.actor?.userId !== row.user_id ||
			request.org.id !== row.org_id ||
			request.credential.kind !== 'mcp-oauth' ||
			request.membership?.role !== binding.role ||
			invocation.callerContext.oauthClientId !== row.client_id ||
			(await taskPermissionHash(env, request)) !== invocation.permissionHash
		)
			throw new Error('MCP task authorization changed.')
		const result = await run({ ...invocation, callerContext }, module)
		await runOnD1Primary(() => finalizeMcpTask(env.APP_DB, taskId, result))
	} catch (error) {
		reportHandledError('mcp-task-workflow-dispatch', error)
		if (row) await runOnD1Primary(() => finalizeMcpTask(env.APP_DB, taskId))
		else
			row = await runOnD1Primary(() =>
				failMcpTaskBeforeDispatch(env.APP_DB, taskId, dispatchToken),
			)
		if (row && runRecord)
			await finishRunRecord({
				env,
				handle: runRecord,
				status: 'error',
				error,
				onlyIfRunning: true,
			})
	} finally {
		if (row) await releaseTaskSlot(env, row)
	}
}
