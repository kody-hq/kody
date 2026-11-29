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
import { repoSessionIdSchema, repoStatusOutputSchema } from './repo-shared.ts'

const fileLevelApiNote =
	'This is the file-level repo session API: use `repoRebaseSession` to merge from the published default branch. There is no git-command channel; branch, checkout, and remote operations are not available in sessions (use the git lane via `packageGetGitRemote` for full git).'

const repoStatusEffect = Effect.fn('repo-status.repoStatus')(function* (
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
		'repo-status.session.sessionStatus',
		() =>
			repoSessionRpc(ctx.env, args.session_id).sessionStatus({
				sessionId: args.session_id,
				userId: ownerId,
			}),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	return { status }
})

export const repoStatusCapability = defineDomainCapability(
	capabilityDomainNames.repo,
	{
		name: 'repoStatus',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description: [
			'Return git status for the active repo session workspace.',
			fileLevelApiNote,
		].join(' '),
		keywords: ['repo', 'session', 'status', 'git', 'workspace'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: repoSessionIdSchema,
		outputSchema: repoStatusOutputSchema,
		handler: (args, ctx) => runEdge(repoStatusEffect(args, ctx)),
	},
)
