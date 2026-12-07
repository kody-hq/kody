import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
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
import type { ExecuteToolCallArgs } from '#mcp/tools/execute.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { computeEffectivePermissions } from '#worker/authorization/authorize.ts'
import { assertWithinEntitlement } from '#worker/entitlements/service.ts'
import { oauthGrantExists } from '#worker/oauth-grants.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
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
	fenceMcpTaskDispatch,
	finalizeMcpTask,
	isMcpTaskGrantRevoked,
	mcpTaskTtlMs,
	newMcpTaskId,
	readMcpWorkflowActivation,
	type McpTaskPrincipal,
	type McpWorkflowTaskRow,
} from './store.ts'

export type McpTaskWorkflowPayload = {
	sourceType: 'mcp-task'
	taskId: string
}

type TaskInvocation = {
	callerContext: McpCallerContext
	args: ExecuteToolCallArgs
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
		await env.DYNAMIC_CALLABLE_WORKFLOWS.create({
			id,
			params: {
				sourceType: 'mcp-task',
				taskId,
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

export async function cancelMcpTaskWorkflow(
	env: CleanupEnv,
	row: McpWorkflowTaskRow,
) {
	try {
		const instance = await env.DYNAMIC_CALLABLE_WORKFLOWS.get(
			workflowId(row.task_id),
		)
		await instance.terminate()
	} catch (error) {
		reportHandledError('mcp-task-workflow-terminate', error)
	} finally {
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
		if (stopped.meta.changes) await cancelMcpTaskWorkflow(env, row)
		else await releaseTaskSlot(env, row)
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
) {
	if (instanceId !== workflowId(taskId) || !/^[0-9a-f]{32}$/.test(taskId)) {
		throw new Error('Invalid MCP task workflow.')
	}
	const activationDeadline = Date.now() + 20_000
	while (true) {
		const activation = await runOnD1Primary(() =>
			readMcpWorkflowActivation(env.APP_DB, taskId),
		)
		if (!activation) return
		if (activation.activated_at !== null) break
		if (Date.now() >= activationDeadline) return
		await scheduler.wait(500)
	}
	const row = await runOnD1Primary(() =>
		fenceMcpTaskDispatch(env.APP_DB, taskId),
	)
	if (!row) return
	try {
		const [grant, binding, revoked] = await Promise.all([
			oauthGrantExists(env, row.user_id, row.grant_id),
			runOnD1Primary(() =>
				loadLiveOrgBindingForOrg(env.APP_DB, row.user_id, row.org_id),
			),
			runOnD1Primary(() =>
				isMcpTaskGrantRevoked(env.APP_DB, row.user_id, row.grant_id),
			),
		])
		if (!grant || revoked || !binding?.role)
			throw new Error('MCP task authorization changed.')
		const { module, invocation } = await readMcpTaskArtifact<StoredInvocation>(
			env,
			artifactRef(row),
		)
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
		await runOnD1Primary(() => finalizeMcpTask(env.APP_DB, taskId))
	} finally {
		await releaseTaskSlot(env, row)
	}
}
