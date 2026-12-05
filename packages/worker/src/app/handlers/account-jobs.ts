import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { packageIdFromJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import { authorize, orgResource } from '#worker/authorization/authorize.ts'
import { runJobNowViaManager } from '#worker/jobs/manager-client.ts'
import { updateJob } from '#worker/jobs/service.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

function buildCallerContext(input: {
	env: Env
	request: Request
	user: AuthenticatedUser
}) {
	return createMcpCallerContext({
		baseUrl: getAppBaseUrl({
			env: input.env,
			requestUrl: input.request.url,
		}),
		source: { kind: 'session' },
		executionOrigin: 'interactive',
		user: input.user.mcpUser,
		orgBinding: {
			org: input.user.request.org,
			role: input.user.request.membership?.role ?? null,
		},
	})
}

export async function setAccountJobKillSwitch(input: {
	env: Env
	user: AuthenticatedUser
	id: string
	killSwitchEnabled: boolean
	request: Request
}) {
	const id = input.id.trim()
	if (!id) throw new Error('Job id is required.')
	const killSwitchEnabled = input.killSwitchEnabled
	if (typeof killSwitchEnabled !== 'boolean') {
		throw new Error('killSwitchEnabled must be a boolean.')
	}
	const request = input.user.request
	const auth = { env: input.env, request }
	await authorize(auth, 'job:write', orgResource(request, 'job', id))
	const packageId = packageIdFromJobId(id)
	if (packageId) {
		await authorize(
			auth,
			'package:write',
			orgResource(request, 'package', packageId),
		)
	}
	await updateJob({
		env: input.env,
		callerContext: buildCallerContext(input),
		body: { id, killSwitchEnabled },
	})
	return operationResult({ ok: true, jobId: id, killSwitchEnabled })
}

export async function runAccountJobNow(input: {
	env: Env
	user: AuthenticatedUser
	id: string
	request: Request
}) {
	const id = input.id.trim()
	if (!id) throw new Error('Job id is required.')
	const request = input.user.request
	const auth = { env: input.env, request }
	await authorize(auth, 'job:execute', orgResource(request, 'job', id))
	const packageId = packageIdFromJobId(id)
	if (packageId) {
		await authorize(
			auth,
			'package:execute',
			orgResource(request, 'package', packageId),
		)
	}
	const result = await runJobNowViaManager({
		env: input.env,
		userId: ownerIdFromCaller({
			request,
			user: input.user.mcpUser,
		}),
		jobId: id,
		callerContext: buildCallerContext(input),
	})
	const contextRun = result.execution.ok
		? contextRunFrom((result.execution as { result?: unknown }).result)
		: null
	return operationResult({
		ok: true,
		jobId: id,
		runNow: {
			ok: result.execution.ok,
			error: result.execution.ok ? null : result.execution.error,
			...(contextRun ? { contextRun } : {}),
		},
	})
}

/** A Run now that handed off to an execution context has not finished yet. */
function contextRunFrom(value: unknown) {
	if (!value || typeof value !== 'object') return null
	const run = value as Record<string, unknown>
	const context = typeof run.context === 'string' ? run.context : null
	if (run.status === 'queued_for_execution_context' && context) {
		return {
			state: 'queued' as const,
			context,
			expiresAt: typeof run.expiresAt === 'string' ? run.expiresAt : null,
		}
	}
	if (run.status === 'running_on_execution_context' && context) {
		return { state: 'running' as const, context, expiresAt: null }
	}
	return null
}
