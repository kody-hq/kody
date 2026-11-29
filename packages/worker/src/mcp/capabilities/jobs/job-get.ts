import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { loadResourceListScope } from '#worker/authorization/authorize.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { resolveCronJobEnablementHint } from '#worker/enablements/job-enablement-hint.ts'
import { getJobInspection } from '#worker/jobs/inspect.ts'
import { listRunRecords } from '#worker/run-records/service.ts'
import {
	buildJobInspectionOutput,
	buildJobManagerDebugOutput,
	buildJobSourceInspectionOutput,
	formatJobRecentRunFromRecord,
	jobGetInputSchema,
	jobGetOutputSchema,
	authorizeJob,
	resolveJobGetId,
} from './shared.ts'

export const jobGetCapability = defineDomainCapability(
	capabilityDomainNames.jobs,
	{
		name: 'jobGet',
		contextRuns: 'allow',
		orgPermission: 'job:read',
		description:
			'Load one existing scheduled job for the signed-in user, including debugging fields such as run counters, last error, recent run history from run records (with run ids for runGet log drill-down), current alarm state, and optionally the published source code. Recurring schedules belong on a package (`kody.jobs`); deferred one-shots use `workflows.create`.',
		keywords: [
			'job',
			'inspect',
			'debug',
			'status',
			'scheduled job',
			'source code',
			'recent runs',
			'logs',
		],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: jobGetInputSchema,
		outputSchema: jobGetOutputSchema,
		handler(args, ctx) {
			return Effect.gen(function* () {
				requireMcpUser(ctx.callerContext)
				const jobId = resolveJobGetId(args)
				yield* authorizeJob({
					env: ctx.env,
					callerContext: ctx.callerContext,
					permission: 'job:read',
					jobId,
				})
				const [inspection, scope] = yield* Effect.all(
					[
						legacy('getJobInspection', () =>
							getJobInspection({
								env: ctx.env,
								userId: ownerIdFromCaller(ctx.callerContext),
								jobId,
								includeCode: args.includeCode ?? false,
							}),
						),
						legacy('loadResourceListScope', () =>
							loadResourceListScope(
								{ env: ctx.env, request: requireMcpRequest(ctx.callerContext) },
								'job:read',
								'job',
							),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const recentPage = yield* legacy('listRunRecords', () =>
					listRunRecords({
						env: ctx.env,
						userId: ownerIdFromCaller(ctx.callerContext),
						filter: { jobId, surface: 'job' },
						limit: 10,
					}),
				)
				const recentRuns = recentPage.runs.flatMap((run) => {
					const formatted = formatJobRecentRunFromRecord(run)
					return formatted ? [formatted] : []
				})
				const enablementHint = yield* legacy(
					'resolveCronJobEnablementHint',
					() =>
						resolveCronJobEnablementHint({
							env: ctx.env,
							orgId: ownerIdFromCaller(ctx.callerContext),
							jobId: inspection.job.id,
							jobName: inspection.job.name,
							enabled: inspection.job.enabled,
						}),
				)
				return {
					job: buildJobInspectionOutput(inspection.job, {
						recentRuns,
						enablementHint,
					}),
					alarm: buildJobManagerDebugOutput(inspection.alarm, scope),
					...(inspection.source
						? { source: buildJobSourceInspectionOutput(inspection.source) }
						: {}),
				}
			})
		},
	},
)
