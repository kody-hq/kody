import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	authorizeOrgWide,
	listScopeIncludes,
	loadResourceListScope,
} from '#worker/authorization/authorize.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { getRunRecord } from '#worker/run-records/service.ts'
import { findStartedContextRun } from '#worker/execution-contexts/service.ts'
import {
	formatRunRecord,
	formatRunRecordLog,
	runRecordLogSchema,
	runRecordSchema,
} from './shared.ts'

const inputSchema = z.object({
	run_id: z
		.string()
		.min(1)
		.describe(
			'Run id from runList, jobGet recent_runs, or another run reference.',
		),
})

const outputSchema = z.object({
	run: runRecordSchema,
	result: z
		.unknown()
		.optional()
		.describe(
			'Return value of a finished run (same bounded snapshot as run.metadata.result, capped at 4 KiB). Omitted while running or when the run kept none.',
		),
	logs: z.array(runRecordLogSchema),
})

export const runGetCapability = defineDomainCapability(
	capabilityDomainNames.runs,
	{
		name: 'runGet',
		walletGuard: 'run_read',
		contextRuns: 'allow',
		orgPermission: 'job:read',
		description:
			'Load one retained run with its captured log lines, error details, soft triage fields (error_triage / note / who / when), and (when available) the handler return value as `result` (a bounded snapshot, also at metadata.result) — useful for webhook deliveries, package exports, execute runs, and workflow runs. Works for ignored/resolved runs too. Records are retained about 30 days, capped per user, and pruned failure-last. Runs that started on an execution context stay findable from execution context history for 30 days (outcome, failure reason, error summary, no logs) after the full record is pruned.',
		keywords: [
			'run',
			'logs',
			'debug',
			'failure',
			'error',
			'crash',
			'trace',
			'stack',
			'why did it fail',
			'ignored',
			'resolved',
			'triage',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return Effect.gen(function* () {
				requireMcpUser(ctx.callerContext)
				const request = ctx.callerContext.request
				const actor = request?.actor
				const result =
					(yield* legacy('getRunRecord', () =>
						getRunRecord({
							env: ctx.env,
							userId: ownerIdFromCaller(ctx.callerContext),
							runId: args.run_id,
						}),
					)) ??
					(request && actor
						? yield* legacy('findStartedContextRun', () =>
								findStartedContextRun(ctx.env, {
									orgId: request.org.id,
									userId: actor.userId,
									runId: args.run_id,
								}),
							).pipe(
								Effect.flatMap((run) =>
									run
										? Effect.try({
												try: () => ({ run, logs: [] }),
												catch: (error) => error,
											})
										: Effect.try({ try: () => null, catch: (error) => error }),
								),
							)
						: null)
				if (!result) {
					return yield* Effect.fail(
						new McpCallerError(`Run "${args.run_id}" was not found.`),
					)
				}
				const auth = {
					env: ctx.env,
					request: requireMcpRequest(ctx.callerContext),
				}
				const scope = yield* legacy('loadResourceListScope', () =>
					loadResourceListScope(auth, 'job:read', 'job'),
				)
				const jobId = result.run.jobId
				if (!jobId || !listScopeIncludes(scope, jobId)) {
					yield* legacy('authorizeOrgWide', () =>
						authorizeOrgWide(auth, 'job:read'),
					)
				}
				const retained = result.run.metadata['result']
				return {
					run: formatRunRecord(result.run),
					...(result.run.status !== 'running' && retained !== undefined
						? { result: retained }
						: {}),
					logs: result.logs.map(formatRunRecordLog),
				}
			})
		},
	},
)
