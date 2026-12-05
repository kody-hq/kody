import { z } from 'zod'
import { workflowRunRetry } from '#worker/package-runtime/workflow-statuses.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'
import {
	checkOrgWide,
	checkPermission,
	computeEffectivePermissions,
	orgResource,
} from '#worker/authorization/authorize.ts'
import { packageRunResultKey } from '#worker/repo/package-check-upload.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export const packageRunResultCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageRunResult',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description:
			'Poll a packageCheck or packagePublishExternalPush workflow ID until available or status is complete, errored, terminated or cancelled. progress shows phase and chunk counts; result carries the check or publish answer, including publish refusals (errored). Infrastructure failures store no result: use last_error, retryable and retry_hint. Results expire after one day. Null status means no matching run for this account. For other workflows use workflowRunList.',
		keywords: ['package', 'check', 'publish', 'result', 'workflow', 'run'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			workflow_id: z
				.string()
				.min(1)
				.describe('`workflow_id` from the dispatched packageCheck or publish.'),
		}),
		outputSchema: z.object({
			available: z.boolean(),
			kind: z
				.enum(['packageCheck', 'packagePublishExternalPush'])
				.nullable()
				.describe('Which operation the run executed; null when unavailable.'),
			result: z
				.record(z.string(), z.unknown())
				.nullable()
				.describe('The stored result; null when unavailable.'),
			status: z
				.string()
				.nullable()
				.describe(
					'Workflow status of the run, such as queued, running, complete, or errored. Null when the account has no check or publish run with this id.',
				),
			progress: z
				.object({
					phase: z.string(),
					message: z.string(),
					done: z.number().optional(),
					total: z.number().optional(),
				})
				.nullable()
				.describe('Where a running run is; null before its first report.'),
			last_error: z
				.string()
				.nullable()
				.describe(
					'Why the run errored, was terminated, or was cancelled; null otherwise.',
				),
			retryable: z
				.boolean()
				.describe(
					'True when the run failed in a way that starting it again fixes (a Kody infrastructure failure).',
				),
			retry_hint: z
				.string()
				.nullable()
				.describe('How to retry when retryable is true; null otherwise.'),
		}),
		async handler(args, ctx) {
			const user = requireMcpUser(ctx.callerContext)
			const request = requireMcpRequest(ctx.callerContext)
			const owner = await resolvePackageOwnerContext(ctx.env, {
				user,
				request,
			})
			const access = await computeEffectivePermissions({
				env: ctx.env,
				request,
			})
			const { getPackageRunForUser } =
				await import('#worker/package-runtime/package-workflows.ts')
			const run = await getPackageRunForUser({
				env: ctx.env,
				userId: owner.ownerUserId,
				id: args.workflow_id,
				canRead: (packageId) =>
					packageId
						? checkPermission(
								access,
								'package:read',
								orgResource(request, 'package', packageId),
							).allowed
						: checkOrgWide(access, 'package:read').allowed,
			})
			if (!run) {
				return {
					available: false,
					kind: null,
					result: null,
					status: null,
					progress: null,
					last_error: null,
					...workflowRunRetry({ status: null, retryHint: null }),
				}
			}
			const state = {
				status: run.status,
				progress: run.progress,
				last_error: run.lastError,
				...workflowRunRetry({
					status: run.status,
					retryHint: run.retryHint ?? null,
				}),
			}
			// Read after the status: a run seen terminal has already stored its
			// result. The key embeds the owner, so another account's run id finds
			// nothing.
			const object = await withDeadline(
				{ label: 'repo_session_blobs.get', timeoutMs: outboundTimeoutMs.r2 },
				() =>
					ctx.env.REPO_SESSION_BLOBS.get(
						packageRunResultKey(owner.ownerUserId, args.workflow_id),
					),
			)
			if (!object) {
				return { available: false, kind: null, result: null, ...state }
			}
			const stored = (await object.json()) as Record<string, unknown>
			if (stored['kind'] === 'packagePublishExternalPush') {
				return {
					available: true,
					kind: 'packagePublishExternalPush' as const,
					result: (stored['result'] ?? {}) as Record<string, unknown>,
					...state,
				}
			}
			if (stored['kind'] === 'packageCheck') {
				const { kind: _kind, ...result } = stored
				return {
					available: true,
					kind: 'packageCheck' as const,
					result,
					...state,
				}
			}
			throw new McpCallerError('Stored run result has an unknown kind.')
		},
	},
)
