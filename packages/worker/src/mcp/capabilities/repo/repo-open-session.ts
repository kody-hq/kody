// effect-edge: MCP capability handler must return a Promise
import * as Duration from 'effect/Duration'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import * as Schedule from 'effect/Schedule'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import type {
	CapabilityContext,
	InferCapabilitySchema,
} from '#mcp/capabilities/types.ts'
import { authorizePackageWrite } from '#worker/authorization/authorize.ts'
import { assertWithinEntitlement } from '#worker/entitlements/service.ts'
import {
	packageOwnerEntitlementEmail,
	resolvePackageOwnerContext,
} from '#worker/package-registry/package-owner.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import {
	countActiveRepoSessions,
	getActiveRepoSessionByConversation,
} from '#worker/repo/repo-sessions.ts'
import {
	buildPublishedCommitHeadMismatchCallerMessage,
	isPublishedCommitHeadMismatchMessage,
} from '#worker/repo/source-safety-policy.ts'
import { isCloudflareOpaqueInternalErrorMessage } from '#worker/cloudflare-opaque-internal-error.ts'
import { resolveRepoSourceReference } from './repo-resolve-target.ts'
import {
	repoOpenSessionInputSchema,
	repoOpenSessionOutputSchema,
} from './repo-shared.ts'

const openSessionTransientRetryDelaysMs = [100, 500] as const

const createRepoSessionId = Effect.fn('repo-open-session.createRepoSessionId')(
	function* () {
		return (
			crypto.randomUUID?.() ??
			`repo-session-${(yield* Clock.currentTimeMillis).toString(36)}-${Math.random()
				.toString(36)
				.slice(2, 10)}`
		)
	},
)

function mapOpenSessionError(error: unknown) {
	const message = getErrorMessage(error)
	// Unpublished git-lane pushes leave HEAD ahead of published_commit
	// until packagePublishExternalPush (or reconcile) lands. Keep the
	// safety gate, but classify it as a caller precondition so Sentry
	// does not open platform-bug issues for expected workflow state.
	if (isPublishedCommitHeadMismatchMessage(message)) {
		return new McpCallerError(
			buildPublishedCommitHeadMismatchCallerMessage(message),
			{ cause: error },
		)
	}
	return error
}

const repoOpenSessionEffect = Effect.fn('repo-open-session.repoOpenSession')(
	function* (
		args: InferCapabilitySchema<typeof repoOpenSessionInputSchema>,
		ctx: CapabilityContext,
	) {
		const owner = yield* legacy('resolvePackageOwnerContext', () =>
			resolvePackageOwnerContext(ctx.env, {
				user: requireMcpUser(ctx.callerContext),
				request: requireMcpRequest(ctx.callerContext),
			}),
		)
		const requested = yield* resolveRepoSourceReference({
			db: ctx.env.APP_DB,
			userId: owner.ownerUserId,
			ownerScope: owner.ownerScope,
			args,
		})
		const { resolvedTarget } = requested
		if (resolvedTarget.kind === 'package') {
			yield* legacy('authorizePackageWrite', () =>
				authorizePackageWrite(
					{ env: ctx.env, request: ctx.callerContext.request },
					{
						id: resolvedTarget.package_id,
						userId: requested.source.user_id,
						label: resolvedTarget.name,
					},
				),
			)
		}
		const conversationId = args.conversation_id
		const existingSession =
			conversationId == null
				? null
				: yield* legacy('getActiveRepoSessionByConversation', () =>
						getActiveRepoSessionByConversation(ctx.env, {
							userId: owner.ownerUserId,
							conversationId,
						}),
					)
		if (existingSession) {
			if (existingSession.source_id !== requested.source.id) {
				return yield* Effect.fail(
					new McpCallerError(
						'Active repo session does not match the requested source. Discard the current session before opening a new source.',
					),
				)
			}
			const session = yield* outbound(
				'repo-open-session.session.getSessionInfo',
				() =>
					repoSessionRpc(ctx.env, existingSession.id).getSessionInfo({
						sessionId: existingSession.id,
						userId: owner.ownerUserId,
					}),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause))
			return {
				...session,
				resolved_target: requested.resolvedTarget,
			}
		}

		yield* legacy('assertWithinEntitlement', () =>
			assertWithinEntitlement({
				db: ctx.env.APP_DB,
				userId: owner.ownerUserId,
				email: packageOwnerEntitlementEmail(owner),
				resource: 'repo_sessions',
				getCurrent: () => countActiveRepoSessions(ctx.env, owner.ownerUserId),
			}),
		)

		// Opaque Cloudflare platform internals (KODY-CLOUDFLARE-4H) are brief
		// infrastructure blips with no app signature. Each attempt uses a
		// fresh session id / DO so a partial prior attempt cannot poison the
		// retry; abandoned branches are swept by repo-session cleanup.
		const retrySchedule = Schedule.fromStepWithMetadata(
			Effect.succeed(({ attempt, input }: Schedule.InputMetadata<unknown>) => {
				const message = getErrorMessage(input)
				const retryDelayMs = openSessionTransientRetryDelaysMs[attempt - 1]
				if (
					retryDelayMs === undefined ||
					!isCloudflareOpaqueInternalErrorMessage(message)
				) {
					return Cause.done()
				}
				return Effect.sync((): [void, Duration.Duration] => {
					console.warn(
						JSON.stringify({
							message:
								'repoOpenSession transient Cloudflare opaque internal error',
							sourceId: requested.source.id,
							attempt,
							nextDelayMs: retryDelayMs,
							errorMessage: message,
						}),
					)
					return [undefined, Duration.millis(retryDelayMs)]
				})
			}),
		)
		const session = yield* Effect.gen(function* () {
			const sessionId = yield* createRepoSessionId()
			return yield* outbound(
				'repo-open-session.session.openSession',
				() =>
					repoSessionRpc(ctx.env, sessionId).openSession({
						sessionId,
						sourceId: requested.source.id,
						userId: owner.ownerUserId,
						baseUrl: ctx.callerContext.baseUrl,
						conversationId: args.conversation_id ?? null,
						sourceRoot: args.source_root ?? requested.source.source_root,
						defaultBranch: args.default_branch ?? null,
					}),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause))
		}).pipe(Effect.retry(retrySchedule), Effect.mapError(mapOpenSessionError))
		return {
			...session,
			resolved_target: requested.resolvedTarget,
		}
	},
)

export const repoOpenSessionCapability = defineDomainCapability(
	capabilityDomainNames.repo,
	{
		name: 'repoOpenSession',
		walletGuard: 'repo_change',
		contextRuns: 'allow',
		orgPermission: 'package:write',
		description:
			"Open or resume an MCP-native repo-backed editing session for a saved source artifact when editing through Kody tools instead of a local clone. Later repo capabilities can read, search, edit, validate, and publish against a mutable session branch. Pass conversation_id to resume that conversation's active session. Omitting conversation_id always mints a new session so concurrent callers of the same source do not share a workspace that has not checkpointed yet.",
		keywords: ['repo', 'session', 'open', 'resume', 'artifact', 'source'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: repoOpenSessionInputSchema,
		outputSchema: repoOpenSessionOutputSchema,
		handler: (args, ctx) => runEdge(repoOpenSessionEffect(args, ctx)),
	},
)
