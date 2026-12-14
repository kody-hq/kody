import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { z } from 'zod'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { localExecuteRanOnMetadata } from '#worker/run-records/run-location.ts'
import {
	beginRunRecord,
	ensureRunRecordStarted,
	finishRunRecord,
	getRunRecord,
} from '#worker/run-records/service.ts'
import type { RunRecordHandle } from '#worker/run-records/types.ts'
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
	'localExecuteRunBegin' | 'localExecuteRunFinish'
>

function requireLocalCaller(
	ctx: Parameters<NativeApiOperationDefinition['handler']>[1],
) {
	const principal = requireLocalExecuteHttpPrincipal(ctx)
	// Context runs already have a hosted run record; a second one would double count.
	if (principal.kind === 'execution-context-run') {
		throw invalidRequest(
			'Execution-context runs already record their run. Only kody execute --local reports here.',
		)
	}
	return requireMcpRequest(ctx.callerContext).org.id
}

function isLocalRun(metadata: Record<string, unknown>) {
	const ranOn = metadata['ranOn']
	return (
		typeof ranOn === 'object' &&
		ranOn !== null &&
		(ranOn as { kind?: unknown }).kind === localExecuteRanOnMetadata.kind
	)
}

export const localExecuteRunRecordOperationDefinitions: Record<
	LocalExecuteRunRecordOperationId,
	NativeApiOperationDefinition
> = {
	localExecuteRunBegin: {
		summary: 'Begin the run record for kody execute --local',
		description:
			'Start a running `execute` run record that ran on the caller machine (`ranOn.kind` `local`), so `kody execute --local` shows on Overview and Activity. Finish it with `localExecuteRunFinish`. Requires `org:execute` and a scoped API token or CLI MCP OAuth bearer.',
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
	localExecuteRunFinish: {
		summary: 'Finish the run record for kody execute --local',
		description:
			'Finish a running `kody execute --local` run record started by `localExecuteRunBegin` as `success` or `error`. Only local runs that are still running can be finished. Requires `org:execute` and a scoped API token or CLI MCP OAuth bearer.',
		inputSchema: localExecuteRunFinishInputSchema,
		outputSchema: localExecuteRunFinishOutputSchema,
		readOnly: false,
		async handler(params, ctx) {
			const userId = requireLocalCaller(ctx)
			const input = parseNativeInput(localExecuteRunFinishInputSchema, params)
			const found = await withDeadline(
				{
					label: 'run_log.get_run',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					getRunRecord({
						env: ctx.env,
						userId,
						runId: input.runId,
					}),
			)
			const run = found?.run
			if (!run || run.surface !== 'execute' || !isLocalRun(run.metadata)) {
				throw notFound('Local execute run not found.')
			}
			if (run.status !== 'running') {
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
