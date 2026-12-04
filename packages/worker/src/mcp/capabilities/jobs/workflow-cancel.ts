import { packageIdFromJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import {
	authorize,
	authorizeOrgWide,
	checkPermission,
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

export const workflowCancelCapability = defineDomainCapability(
	capabilityDomainNames.jobs,
	{
		name: 'workflowRunCancel',
		contextRuns: 'allow',
		orgPermission: 'none',
		description:
			'Cancel a Cloudflare Workflow run created through kody:runtime workflows.create by id. Terminates the underlying workflow instance and marks the run cancelled; cancelling an already-finished run is a safe no-op.',
		keywords: [
			'workflow',
			'cancel',
			'stop',
			'terminate',
			'abort',
			'kill',
			'halt',
			'background',
		],
		readOnly: false,
		idempotent: true,
		destructive: true,
		inputSchema: z.object({
			id: z
				.string()
				.min(1)
				.describe(
					'Workflow run id from workflowRunList or workflows.create output (dynwf-… inline runs or pkgwf-… package runs).',
				),
		}),
		outputSchema: z.object({
			id: z.string(),
			cancelled: z.boolean(),
			already_terminal: z.boolean(),
			status: z
				.enum([
					'queued',
					'running',
					'paused',
					'waiting',
					'waitingForPause',
					'unknown',
					'complete',
					'errored',
					'terminated',
					'cancelled',
				])
				.nullable(),
			message: z.string(),
		}),
		async handler(args, ctx) {
			requireMcpUser(ctx.callerContext)
			const request = requireMcpRequest(ctx.callerContext)
			const auth = { env: ctx.env, request }
			const userId = ownerIdFromCaller(ctx.callerContext)
			const { cancelWorkflowRunForUser, listWorkflowRunPageForUser } =
				await import('#worker/package-runtime/package-workflows.ts')
			const lookup = await listWorkflowRunPageForUser({
				env: ctx.env,
				userId,
				limit: 1,
				cursor: null,
				filter: {
					workflowId: args.id,
					status: null,
					packageId: null,
					since: null,
				},
			})
			const run = lookup.workflows[0] ?? null
			if (!run) {
				// Still enforce surface/org-wide check when the run is absent so
				// unauthorized callers cannot distinguish missing from denied.
				const effective = await computeEffectivePermissions(auth)
				if (
					!effective.isOwner &&
					!checkPermission(effective, 'job:execute').allowed
				) {
					await authorizeOrgWide(auth, 'job:execute')
				}
				throw new Error(
					`Workflow run "${args.id}" was not found for the current user.`,
				)
			}
			const effective = await computeEffectivePermissions(auth)
			if (run.packageId) {
				await authorize(
					auth,
					'package:execute',
					orgResource(request, 'package', run.packageId),
				)
				if (run.sourceId && packageIdFromJobId(run.sourceId)) {
					await authorize(
						auth,
						'job:execute',
						orgResource(request, 'job', run.sourceId),
					)
				}
			} else if (run.sourceId) {
				await authorize(
					auth,
					'job:execute',
					orgResource(request, 'job', run.sourceId),
				)
				const jobPackageId = packageIdFromJobId(run.sourceId)
				if (jobPackageId) {
					await authorize(
						auth,
						'package:execute',
						orgResource(request, 'package', jobPackageId),
					)
				}
			} else {
				// Inline workflow run with no package or job target: Owner-only (subject to token/profile scopes) or org-wide job:execute.
				const ownerAllowed =
					effective.isOwner &&
					(effective.credentialScopes === null ||
						effective.credentialScopes.has('job:execute')) &&
					!effective.profileChain?.inactive
				if (!ownerAllowed) {
					await authorizeOrgWide(auth, 'job:execute')
				}
			}
			const result = await cancelWorkflowRunForUser({
				env: ctx.env,
				userId,
				workflowRunId: args.id,
			})
			switch (result.outcome) {
				case 'not_found':
					throw new Error(
						`Workflow run "${args.id}" was not found for the current user.`,
					)
				case 'already_terminal':
					return {
						id: result.run.id,
						cancelled: false,
						already_terminal: true,
						status: result.run.status,
						message: `Workflow run already finished with status "${result.run.status}"; cancellation is a no-op.`,
					}
				case 'cancelled':
					return {
						id: result.run.id,
						cancelled: true,
						already_terminal: false,
						status: result.run.status,
						message: 'Workflow run cancelled.',
					}
				default: {
					const exhaustive: never = result
					throw new Error(
						`Unhandled cancelWorkflowRunForUser outcome: ${JSON.stringify(exhaustive)}`,
					)
				}
			}
		},
	},
)
