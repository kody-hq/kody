// effect-edge: MCP capability handler must return a Promise
import type {
	CapabilityContext,
	InferCapabilitySchema,
} from '#mcp/capabilities/types.ts'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { authorizeRepoSessionPackageRead } from './authorize-repo-session-package.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import type { RepoCheckKind } from '#worker/repo/checks.ts'
import {
	repoCheckStatusOutputSchema,
	repoSessionIdSchema,
} from './repo-shared.ts'

const repoGetCheckStatusEffect = Effect.fn(
	'repo-get-check-status.repoGetCheckStatus',
)(function* (
	args: InferCapabilitySchema<typeof repoSessionIdSchema>,
	ctx: CapabilityContext,
) {
	yield* Effect.try({
		try: () => requireMcpUser(ctx.callerContext),
		catch: (error) => error,
	})
	const ownerId = ownerIdFromCaller(ctx.callerContext)
	yield* authorizeRepoSessionPackageRead({
		env: ctx.env,
		request: ctx.callerContext.request,
		userId: ownerId,
		sessionId: args.session_id,
	})
	const status = yield* outbound(
		'repo-get-check-status.session.getCheckStatus',
		() =>
			repoSessionRpc(ctx.env, args.session_id).getCheckStatus({
				sessionId: args.session_id,
				userId: ownerId,
			}),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	return {
		run_id: status.runId,
		tree_hash: status.treeHash,
		checked_at: status.checkedAt,
		ok: status.ok ?? false,
		results: (status.results ?? []).map((entry) => ({
			kind: entry.kind as RepoCheckKind,
			ok: entry.ok,
			message: entry.message,
		})),
	}
})

export const repoGetCheckStatusCapability = defineDomainCapability(
	capabilityDomainNames.repo,
	{
		name: 'repoGetCheckStatus',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description:
			'Inspect the most recent Worker-native check run metadata for an active repo session.',
		keywords: ['repo', 'checks', 'status', 'validate', 'session'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: repoSessionIdSchema,
		outputSchema: repoCheckStatusOutputSchema,
		handler: (args, ctx) => runEdge(repoGetCheckStatusEffect(args, ctx)),
	},
)
