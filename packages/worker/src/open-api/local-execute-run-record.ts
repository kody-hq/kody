import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { z } from 'zod'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import {
	isLocalExecuteRunMetadata,
	localExecuteRanOnMetadata,
} from '#worker/run-records/run-location.ts'
import {
	beginRunRecord,
	ensureRunRecordStarted,
	finishRunRecord,
	getRunRecord,
	holdRunRecordRunningUntil,
} from '#worker/run-records/service.ts'
import {
	runRecordPlatformInterruptedErrorName,
	runRecordStaleRunningTtlMsShortLived,
	type RunRecord,
	type RunRecordHandle,
} from '#worker/run-records/types.ts'
import { invalidRequest, notFound } from './errors.ts'
import {
	parseNativeInput,
	requireLocalExecuteHttpPrincipal,
	type NativeApiOperationDefinition,
} from './native-operation-helpers.ts'
import type { NativeApiOperationId } from './operations.ts'

const localExecuteRunBeginInputSchema = z
	.object({
		conversationId: z.string().min(1).max(128).optional(),
	})
	.strict()

const localExecuteRunBeginOutputSchema = z.object({
	runId: z.string(),
	startedAt: z.string(),
})

const localExecuteRunHeartbeatInputSchema = z
	.object({
		runId: z.string().min(1).max(128),
	})
	.strict()

const localExecuteRunHeartbeatOutputSchema = z.object({
	runId: z.string(),
	staleAfter: z.string(),
})

const localExecuteRunFinishInputSchema = z
	.object({
		runId: z.string().min(1).max(128),
		status: z.enum(['success', 'error']),
		errorName: z.string().max(200).optional(),
		errorMessage: z.string().max(4000).optional(),
	})
	.strict()

const localExecuteRunFinishOutputSchema = z.object({
	runId: z.string(),
	status: z.enum(['success', 'error']),
})

export type LocalExecuteRunRecordOperationId = Extract<
	NativeApiOperationId,
	'localExecuteRunBegin' | 'localExecuteRunHeartbeat' | 'localExecuteRunFinish'
>

function requireLocalCaller(
	ctx: Parameters<NativeApiOperationDefinition['handler']>[1],
) {
	const principal = requireLocalExecuteHttpPrincipal(ctx)
	// Context runs already have a hosted run record; a second one would double count.
	if (principal.kind === 'execution-context-run') {
		throw invalidRequest(
			'Execution-context runs already record their run. Only local CLI runs report here.',
		)
	}
	return requireMcpRequest(ctx.callerContext).org.id
}

async function loadLocalExecuteRun(input: {
	env: Env
	userId: ReturnType<typeof requireLocalCaller>
	runId: string
}): Promise<RunRecord> {
	const found = await withDeadline(
		{
			label: 'run_log.get_run',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			getRunRecord({
				env: input.env,
				userId: input.userId,
				runId: input.runId,
			}),
	)
	const run = found?.run
	if (
		!run ||
		run.surface !== 'execute' ||
		!isLocalExecuteRunMetadata(run.metadata)
	) {
		throw notFound('Local execute run not found.')
	}
	return run
}

function canFinishLocalRun(run: Pick<RunRecord, 'status' | 'errorName'>) {
	return (
		run.status === 'running' ||
		(run.status === 'error' &&
			run.errorName === runRecordPlatformInterruptedErrorName)
	)
}

export const localExecuteRunRecordOperationDefinitions: Record<
	LocalExecuteRunRecordOperationId,
	NativeApiOperationDefinition
> = {
	localExecuteRunBegin: {
		summary: 'Begin the run record for local CLI execute',
		description:
			'Start a running `execute` run record that ran on the caller machine (`ranOn.kind` `local`), so local CLI runs show on Overview and Activity. Extend long runs with `localExecuteRunHeartbeat` and finish with `localExecuteRunFinish`. Requires `org:execute` and a scoped API token or CLI MCP OAuth bearer.',
		inputSchema: localExecuteRunBeginInputSchema,
		outputSchema: localExecuteRunBeginOutputSchema,
		readOnly: false,
		async handler(params, ctx) {
			const userId = requireLocalCaller(ctx)
			parseNativeInput(localExecuteRunBeginInputSchema, params)
			const handle = beginRunRecord({
				env: ctx.env,
				userId,
				request: ctx.callerContext.request,
				context: {
					surface: 'execute',
					name: null,
					metadata: { ranOn: { ...localExecuteRanOnMetadata } },
				},
				...(ctx.waitUntil ? { waitUntil: ctx.waitUntil } : {}),
			})
			if (
				!handle ||
				!(await ensureRunRecordStarted({ env: ctx.env, handle }))
			) {
				throw new Error('Could not start the local execute run record.')
			}
			return { runId: handle.id, startedAt: handle.startedAt }
		},
	},
	localExecuteRunHeartbeat: {
		summary: 'Extend the stale-running window for a local CLI execute run',
		description:
			'Keep a running local CLI execute record started by `localExecuteRunBegin` from being marked `platform_interrupted` while the local run is still active. Only local runs that are still running can be extended. Requires `org:execute` and a scoped API token or CLI MCP OAuth bearer.',
		inputSchema: localExecuteRunHeartbeatInputSchema,
		outputSchema: localExecuteRunHeartbeatOutputSchema,
		readOnly: false,
		async handler(params, ctx) {
			const userId = requireLocalCaller(ctx)
			const input = parseNativeInput(
				localExecuteRunHeartbeatInputSchema,
				params,
			)
			const run = await loadLocalExecuteRun({
				env: ctx.env,
				userId,
				runId: input.runId,
			})
			if (run.status !== 'running') {
				throw invalidRequest('Local execute run already finished.', {
					code: 'run_already_finished',
				})
			}
			const staleAfter = new Date(
				Date.now() + runRecordStaleRunningTtlMsShortLived,
			).toISOString()
			const held = await holdRunRecordRunningUntil({
				env: ctx.env,
				userId,
				runId: run.id,
				staleAfter,
			})
			if (!held) {
				throw invalidRequest('Local execute run already finished.', {
					code: 'run_already_finished',
				})
			}
			return { runId: run.id, staleAfter }
		},
	},
	localExecuteRunFinish: {
		summary: 'Finish the run record for local CLI execute',
		description:
			'Finish a local CLI execute record started by `localExecuteRunBegin` as `success` or `error`. Accepts local runs that are still running, or local runs that were reconciled as `platform_interrupted` before the CLI reported completion (replacing the interrupted row). Requires `org:execute` and a scoped API token or CLI MCP OAuth bearer.',
		inputSchema: localExecuteRunFinishInputSchema,
		outputSchema: localExecuteRunFinishOutputSchema,
		readOnly: false,
		async handler(params, ctx) {
			const userId = requireLocalCaller(ctx)
			const input = parseNativeInput(localExecuteRunFinishInputSchema, params)
			const run = await loadLocalExecuteRun({
				env: ctx.env,
				userId,
				runId: input.runId,
			})
			if (!canFinishLocalRun(run)) {
				throw invalidRequest('Local execute run already finished.', {
					code: 'run_already_finished',
				})
			}
			const handle: RunRecordHandle = {
				id: run.id,
				userId,
				startedAt: run.startedAt,
				persistence: 'eager',
				context: {
					surface: 'execute',
					name: run.name,
					startedBy: run.startedBy ?? null,
					metadata: run.metadata,
				},
			}
			const error =
				input.status === 'error'
					? Object.assign(
							new Error(input.errorMessage ?? 'Local execute failed.'),
							{
								name: input.errorName ?? 'Error',
							},
						)
					: undefined
			const finished = await finishRunRecord({
				env: ctx.env,
				handle,
				status: input.status,
				...(error ? { error } : {}),
				...(ctx.waitUntil ? { waitUntil: ctx.waitUntil } : {}),
			})
			if (!finished) {
				throw new Error('Could not finish the local execute run record.')
			}
			return { runId: run.id, status: input.status }
		},
	},
}
