import {
	assertOrgWideTargetlessRun,
	authorizeOrgWide,
	allowsTargetlessOwner,
	computeEffectivePermissions,
	listScopeIncludes,
	resourceListScope,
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
	countHopRecordingFailure,
	ownedHopRecordingKey,
} from '#worker/execution-contexts/hop-recording.ts'
import {
	ecpHopSampleTimingFields,
	type EcpHopSample,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	formatRunRecord,
	formatRunRecordLog,
	runRecordLogSchema,
	runRecordSchema,
} from './shared.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const inputSchema = z.object({
	run_id: z
		.string()
		.min(1)
		.describe(
			'Run id from runList, jobGet recent_runs, or another run reference.',
		),
	include_hop_samples: z
		.boolean()
		.optional()
		.describe(
			'Load the full hop recording if this run has a retained artifact.',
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
	hop_samples: z
		.array(
			z.object({
				...Object.fromEntries(
					ecpHopSampleTimingFields.map((field) => [
						field,
						z.number().optional(),
					]),
				),
				op: z.string(),
				storageInventoryRegion: z.string().optional(),
				storageInventoryPrimary: z.boolean().optional(),
				storageWakeSeenBeforeWrite: z.boolean().optional(),
				atMs: z.number(),
				ms: z.number(),
			}),
		)
		.nullable()
		.optional(),
})

export const runGetCapability = defineDomainCapability(
	capabilityDomainNames.runs,
	{
		name: 'runGet',
		walletGuard: 'run_read',
		contextRuns: 'allow',
		orgPermission: { targetlessOwner: 'job:read' },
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
		async handler(args, ctx) {
			requireMcpUser(ctx.callerContext)
			const ownerId = ownerIdFromCaller(ctx.callerContext)
			const request = ctx.callerContext.request
			const result =
				(await withDeadline(
					{
						label: 'run_log.get_run',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						getRunRecord({
							env: ctx.env,
							userId: ownerId,
							runId: args.run_id,
						}),
				)) ??
				(request?.actor
					? await findStartedContextRun(ctx.env, {
							orgId: request.org.id,
							userId: request.actor.userId,
							runId: args.run_id,
						}).then((run) => (run ? { run, logs: [] } : null))
					: null)
			if (!result) {
				throw new McpCallerError(`Run "${args.run_id}" was not found.`)
			}
			const auth = {
				env: ctx.env,
				request: requireMcpRequest(ctx.callerContext),
			}
			const effective = await computeEffectivePermissions(auth)
			const scope = resourceListScope(effective, 'job:read', 'job')
			const packageScope = resourceListScope(
				effective,
				'package:read',
				'package',
			)
			const jobId = result.run.jobId
			const packageId = result.run.packageId
			const allowedByJob = Boolean(jobId && listScopeIncludes(scope, jobId))
			const allowedByPackage = Boolean(
				packageId && listScopeIncludes(packageScope, packageId),
			)
			const allowedTargetless =
				!jobId && !packageId && allowsTargetlessOwner(effective, 'job:read')
			if (!allowedByJob && !allowedByPackage && !allowedTargetless) {
				if (!jobId && !packageId)
					assertOrgWideTargetlessRun(effective, 'job:read')
				else await authorizeOrgWide(auth, 'job:read')
			}
			const retained = result.run.metadata['result']
			const key = args.include_hop_samples
				? ownedHopRecordingKey(result.run.metadata, ownerId)
				: null
			const bucket = ctx.env.REPO_SESSION_BLOBS
			const hopSamples =
				key && bucket
					? await withDeadline(
							{ label: 'hop_recording.read', timeoutMs: outboundTimeoutMs.r2 },
							async () => {
								const artifact = await bucket.get(key)
								return artifact
									? await artifact.json<Array<EcpHopSample>>()
									: null
							},
						).catch(() => {
							countHopRecordingFailure('read')
							return null
						})
					: null
			return {
				run: formatRunRecord(result.run),
				...(result.run.status !== 'running' && retained !== undefined
					? { result: retained }
					: {}),
				logs: result.logs.map(formatRunRecordLog),
				...(args.include_hop_samples ? { hop_samples: hopSamples } : {}),
			}
		},
	},
)
