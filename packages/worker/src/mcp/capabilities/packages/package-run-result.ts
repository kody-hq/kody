import { z } from 'zod'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { workflowRunRetry } from '#worker/package-runtime/workflow-statuses.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'
import { reconciledPushPublishWorkflowName } from '#worker/jobs/reconciled-push-publish.constants.ts'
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
			'Poll a packageCheck, packagePublishExternalPush, or packagePublishReconciledPush workflow ID until available or status is complete, errored, terminated or cancelled. progress shows phase and chunk counts; result carries the check or publish answer, including publish refusals (errored). Infrastructure failures store no result: use last_error, retryable and retry_hint. Results expire after one day. Null status means no matching run for this account. For other workflows use workflowRunList.',
		keywords: ['package', 'check', 'publish', 'result', 'workflow', 'run'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			workflow_id: z
				.string()
				.min(1)
				.describe(
					'`workflow_id` from a dispatched packageCheck or publish, or `winning_workflow_id` from a deduped publish.',
				),
		}),
		outputSchema: z.object({
			available: z.boolean(),
			kind: z
				.enum([
					'packageCheck',
					'packagePublishExternalPush',
					reconciledPushPublishWorkflowName,
				])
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
			const owner = await runD1WithRetry(
				() =>
					resolvePackageOwnerContext(ctx.env, {
						user,
						request: requireMcpRequest(ctx.callerContext),
					}),
				{ maxAttempts: 3, baseDelayMs: 150, jitter: true },
			)
			const { getPackageRunForUser } =
				await import('#worker/package-runtime/package-workflows.ts')
			// package:read follows package runs only: any other workflow run
			// stays behind job:read (workflowRunList).
			const run = await runD1WithRetry(
				() =>
					getPackageRunForUser({
						env: ctx.env,
						userId: owner.ownerUserId,
						id: args.workflow_id,
					}),
				{ maxAttempts: 3, baseDelayMs: 150, jitter: true },
			)
			const state = {
				status: run?.status ?? null,
				progress: run?.progress ?? null,
				last_error: run?.lastError ?? null,
				...workflowRunRetry({
					status: run?.status ?? null,
					retryHint: run?.retryHint ?? null,
				}),
			}
			if (!run) {
				return { available: false, kind: null, result: null, ...state }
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
			const kind = stored['kind']
			if (
				kind === 'packagePublishExternalPush' ||
				kind === reconciledPushPublishWorkflowName
			) {
				return {
					available: true,
					kind,
					result: (stored['result'] ?? {}) as Record<string, unknown>,
					...state,
				} as const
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
