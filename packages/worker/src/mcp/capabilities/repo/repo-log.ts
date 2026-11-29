// effect-edge: MCP capability handler must return a Promise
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
import type {
	CapabilityContext,
	InferCapabilitySchema,
} from '#mcp/capabilities/types.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import { repoLogInputSchema, repoLogOutputSchema } from './repo-shared.ts'

const fileLevelApiNote =
	'This is the file-level repo session API: use `repoRebaseSession` to merge from the published default branch. There is no git-command channel; branch, checkout, and remote operations are not available in sessions (use the git lane via `packageGetGitRemote` for full git).'

const repoLogEffect = Effect.fn('repo-log.repoLog')(function* (
	args: InferCapabilitySchema<typeof repoLogInputSchema>,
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
	const log = yield* outbound(
		'repo-log.session.sessionLog',
		() =>
			repoSessionRpc(ctx.env, args.session_id).sessionLog({
				sessionId: args.session_id,
				userId: ownerId,
				depth: args.depth,
			}),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	return { log }
})

export const repoLogCapability = defineDomainCapability(
	capabilityDomainNames.repo,
	{
		name: 'repoLog',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description: [
			'Return git commit history for the active repo session workspace.',
			fileLevelApiNote,
		].join(' '),
		keywords: ['repo', 'session', 'log', 'history', 'commit'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: repoLogInputSchema,
		outputSchema: repoLogOutputSchema,
		handler: (args, ctx) => runEdge(repoLogEffect(args, ctx)),
	},
)
