import { packageIdFromJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	authorize,
	authorizeOrgWide,
	computeEffectivePermissions,
	orgResource,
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
import {
	getRunRecord,
	updateRunErrorTriage,
} from '#worker/run-records/service.ts'
import {
	formatRunRecord,
	runErrorTriageUpdateSchema,
	runRecordSchema,
	runTriageNoteSchema,
} from './shared.ts'

const inputSchema = z.object({
	run_id: z
		.string()
		.min(1)
		.describe(
			'Run id from runList, runGet, jobGet recent_runs, or another run reference.',
		),
	triage: runErrorTriageUpdateSchema.describe(
		'Set soft triage on a retained error run: ignored (noise / soft-failure), resolved (already fixed), or open (clear triage and show it again in default listings). Does not delete the run or change error_name / error_message.',
	),
	note: runTriageNoteSchema,
})

const outputSchema = z.object({
	run: runRecordSchema,
})

export const runUpdateCapability = defineDomainCapability(
	capabilityDomainNames.runs,
	{
		name: 'runUpdate',
		contextRuns: 'allow',
		orgPermission: ['job:write', 'package:write'],
		description:
			'Mark a retained error run as ignored or resolved (or clear triage back to open) so Activity / runList / runSummary can hide already-handled noise without deleting history. Only error runs accept ignored/resolved; original error details stay intact. Optional note records why. Default runList and runSummary hide ignored/resolved errors — pass error_triage "all", "ignored", or "resolved" on runList to inspect them.',
		keywords: [
			'run',
			'update',
			'triage',
			'ignore',
			'ignored',
			'resolve',
			'resolved',
			'reopen',
			'open',
			'dismiss',
			'noise',
			'activity',
			'failure',
			'error',
		],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			requireMcpUser(ctx.callerContext)
			const request = requireMcpRequest(ctx.callerContext)
			const auth = { env: ctx.env, request }
			const ownerId = ownerIdFromCaller(ctx.callerContext)
			const existing = await withDeadline(
				{
					label: 'run_update.get_run_record',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					getRunRecord({
						env: ctx.env,
						userId: ownerId,
						runId: args.run_id,
					}),
			)
			if (existing?.run.jobId) {
				await authorize(
					auth,
					'job:write',
					orgResource(request, 'job', existing.run.jobId),
				)
				const owningPackageId =
					existing.run.packageId ?? packageIdFromJobId(existing.run.jobId)
				if (owningPackageId) {
					await authorize(
						auth,
						'package:write',
						orgResource(request, 'package', owningPackageId),
					)
				}
			} else if (existing?.run.packageId) {
				await authorize(
					auth,
					'package:write',
					orgResource(request, 'package', existing.run.packageId),
				)
			} else {
				const effective = await computeEffectivePermissions(auth)
				const ownerAllowed =
					effective.isOwner &&
					(effective.credentialScopes === null ||
						effective.credentialScopes.has('job:write')) &&
					!effective.profileChain?.inactive
				if (!ownerAllowed) {
					await authorizeOrgWide(auth, 'job:write')
				}
			}
			const errorTriage = args.triage === 'open' ? null : args.triage
			const outcome = await updateRunErrorTriage({
				env: ctx.env,
				userId: ownerId,
				triagedBy: request.actor?.userId ?? null,
				runId: args.run_id,
				errorTriage,
				triageNote: args.note,
			})
			if (!outcome.ok) {
				switch (outcome.reason) {
					case 'not_found':
					case 'unavailable':
						throw new McpCallerError(`Run "${args.run_id}" was not found.`)
					case 'not_error':
						throw new McpCallerError(
							`Run "${outcome.runId}" has status "${outcome.status}"; only error runs can be ignored or resolved.`,
						)
					default: {
						const exhaustive: never = outcome
						throw new McpCallerError(
							`Unexpected triage outcome: ${JSON.stringify(exhaustive)}`,
						)
					}
				}
			}
			return { run: formatRunRecord(outcome.run) }
		},
	},
)
