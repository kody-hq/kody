import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { authorizeRepoSessionPackageWrite } from './authorize-repo-session-package.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import {
	repoSessionIdSchema,
	repoDiscardSessionOutputSchema,
} from './repo-shared.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export const repoDiscardSessionCapability = defineDomainCapability(
	capabilityDomainNames.repo,
	{
		name: 'repoDiscardSession',
		contextRuns: 'allow',
		orgPermission: 'none',
		description:
			'Discard a repo editing session and delete its tracked workspace state.',
		keywords: ['repo', 'session', 'discard', 'delete', 'close'],
		readOnly: false,
		idempotent: true,
		destructive: true,
		inputSchema: repoSessionIdSchema,
		outputSchema: repoDiscardSessionOutputSchema,
		async handler(args, ctx) {
			requireMcpUser(ctx.callerContext)
			const ownerId = ownerIdFromCaller(ctx.callerContext)
			const canDiscard = await authorizeRepoSessionPackageWrite({
				env: ctx.env,
				request: ctx.callerContext.request,
				userId: ownerId,
				sessionId: args.session_id,
				allowMissingSession: true,
			}).catch((error: unknown) => {
				if (error instanceof AuthorizationError) return false
				throw error
			})
			if (!canDiscard) {
				return {
					ok: true as const,
					session_id: args.session_id,
					deleted: false,
				}
			}
			const result = await withDeadline(
				{
					label: 'repo_session.discard_session',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					repoSessionRpc(ctx.env, args.session_id).discardSession({
						sessionId: args.session_id,
						userId: ownerId,
					}),
			)
			return {
				ok: true as const,
				session_id: result.sessionId,
				deleted: result.deleted,
			}
		},
	},
)
