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
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import { authorizeRepoSessionPackageWrite } from './authorize-repo-session-package.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import {
	repoSessionIdSchema,
	repoDiscardSessionOutputSchema,
} from './repo-shared.ts'

const repoDiscardSessionEffect = Effect.fn(
	'repo-discard-session.repoDiscardSession',
)(function* (
	args: InferCapabilitySchema<typeof repoSessionIdSchema>,
	ctx: CapabilityContext,
) {
	yield* Effect.try({
		try: () => requireMcpUser(ctx.callerContext),
		catch: (error) => error,
	})
	const ownerId = ownerIdFromCaller(ctx.callerContext)
	yield* authorizeRepoSessionPackageWrite({
		env: ctx.env,
		request: ctx.callerContext.request,
		userId: ownerId,
		sessionId: args.session_id,
		allowMissingSession: true,
	})
	const result = yield* outbound(
		'repo-discard-session.session.discardSession',
		() =>
			repoSessionRpc(ctx.env, args.session_id).discardSession({
				sessionId: args.session_id,
				userId: ownerId,
			}),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	return {
		ok: true as const,
		session_id: result.sessionId,
		deleted: result.deleted,
	}
})

export const repoDiscardSessionCapability = defineDomainCapability(
	capabilityDomainNames.repo,
	{
		name: 'repoDiscardSession',
		contextRuns: 'allow',
		orgPermission: 'package:write',
		description:
			'Discard a repo editing session and delete its tracked workspace state.',
		keywords: ['repo', 'session', 'discard', 'delete', 'close'],
		readOnly: false,
		idempotent: true,
		destructive: true,
		inputSchema: repoSessionIdSchema,
		outputSchema: repoDiscardSessionOutputSchema,
		handler: (args, ctx) => runEdge(repoDiscardSessionEffect(args, ctx)),
	},
)
