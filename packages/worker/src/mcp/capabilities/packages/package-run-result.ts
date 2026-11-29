// effect-edge: MCP capability handler must return a Promise
import type {
	CapabilityContext,
	InferCapabilitySchema,
} from '#mcp/capabilities/types.ts'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'
import { packageRunResultKey } from '#worker/repo/package-check-upload.ts'

const packageRunResultInputSchema = z.object({
	workflow_id: z
		.string()
		.min(1)
		.describe('`workflow_id` from the dispatched packageCheck or publish.'),
})

const packageRunResultEffect = Effect.fn('package-run-result.packageRunResult')(
	function* (
		args: InferCapabilitySchema<typeof packageRunResultInputSchema>,
		ctx: CapabilityContext,
	) {
		const user = yield* Effect.try({
			try: () => requireMcpUser(ctx.callerContext),
			catch: (error) => error,
		})
		const owner = yield* legacy('resolvePackageOwnerContext', () =>
			resolvePackageOwnerContext(ctx.env, {
				user,
				request: requireMcpRequest(ctx.callerContext),
			}),
		)
		const { getPackageRunForUser } = yield* legacy(
			'import:package-workflows',
			() => import('#worker/package-runtime/package-workflows.ts'),
		)
		// package:read follows package runs only: any other workflow run
		// stays behind job:read (workflowRunList).
		const run = yield* legacy('getPackageRunForUser', () =>
			getPackageRunForUser({
				env: ctx.env,
				userId: owner.ownerUserId,
				id: args.workflow_id,
			}),
		)
		const state = {
			status: run?.status ?? null,
			progress: run?.progress ?? null,
			last_error: run?.lastError ?? null,
		}
		// Read after the status: a run seen terminal has already stored its
		// result. The key embeds the owner, so another account's run id finds
		// nothing.
		const object = yield* outbound(
			'package-run-result.artifact.get',
			() =>
				ctx.env.REPO_SESSION_BLOBS.get(
					packageRunResultKey(owner.ownerUserId, args.workflow_id),
				),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))
		if (!object) {
			return { available: false, kind: null, result: null, ...state }
		}
		const stored = (yield* outbound(
			'package-run-result.artifact.json',
			() => object.json(),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))) as Record<string, unknown>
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
		return yield* Effect.fail(
			new McpCallerError('Stored run result has an unknown kind.'),
		)
	},
)

export const packageRunResultCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageRunResult',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description:
			'Follow a durable packageCheck or packagePublishExternalPush run by its workflow id, and read its full result once it finishes. Poll until `status` is terminal (`complete`, `errored`, `terminated`, `cancelled`) or `available` is true; `progress` is the current phase, a one-line message, and done/total when the phase is chunked (artifact builds). `kind: "packageCheck"` carries `ok`, `package_name`, `checks`, and `notices` in `result`. `kind: "packagePublishExternalPush"` carries the publish answer in `result` (status, commits, manifest, static dependents, hints, phase timings), including a refusal, whose run ends `errored`. A run Kody itself failed stores no result: its reason is `last_error`. Results expire after one day. `status: null` means no check or publish run with this id exists for the account; other workflow runs are read with workflowRunList.',
		keywords: ['package', 'check', 'publish', 'result', 'workflow', 'run'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: packageRunResultInputSchema,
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
				.describe('Why the run errored; null otherwise.'),
		}),
		handler: (args, ctx) => runEdge(packageRunResultEffect(args, ctx)),
	},
)
