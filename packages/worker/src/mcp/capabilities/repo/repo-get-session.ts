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
import { repoSessionIdSchema, repoSessionInfoSchema } from './repo-shared.ts'

const repoGetSessionEffect = Effect.fn('repo-get-session.repoGetSession')(
	function* (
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
		return yield* outbound(
			'repo-get-session.session.getSessionInfo',
			() =>
				repoSessionRpc(ctx.env, args.session_id).getSessionInfo({
					sessionId: args.session_id,
					userId: ownerId,
				}),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))
	},
)

export const repoGetSessionCapability = defineDomainCapability(
	capabilityDomainNames.repo,
	{
		name: 'repoGetSession',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description:
			'Inspect one repo editing session by id so the model can resume work without reopening it. `last_publish` reports the latest repoPublishSession attempt (running, interrupted, published, not_published, failed), so after an error or dropped connection you can tell whether anything was published before retrying. `published` there means the commit was recorded; packageGet `serving_commit` and `held_commit` say whether it is live or held for approval.',
		keywords: ['repo', 'session', 'inspect', 'resume'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: repoSessionIdSchema,
		outputSchema: repoSessionInfoSchema,
		handler: (args, ctx) => runEdge(repoGetSessionEffect(args, ctx)),
	},
)
