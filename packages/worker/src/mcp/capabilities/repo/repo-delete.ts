// effect-edge: MCP capability handler must return a Promise
import type {
	CapabilityContext,
	InferCapabilitySchema,
} from '#mcp/capabilities/types.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpUser } from '#mcp/capabilities/meta/require-user.ts'
import { cleanupArtifactReposForSource } from '#worker/repo/artifact-repo-cleanup.ts'
import { deleteEntitySource } from '#worker/repo/entity-sources.ts'
import { deleteUserRepo } from '#worker/repo/user-repos.ts'
import { resolveOwnedUserRepo } from './resolve-user-repo.ts'

const repoIdentitySchema = z
	.object({
		repo_id: z.string().min(1).optional(),
		name: z.string().min(1).optional(),
	})
	.superRefine((value, ctx) => {
		const count =
			(value.repo_id !== undefined ? 1 : 0) + (value.name !== undefined ? 1 : 0)
		if (count !== 1) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['repo_id'],
				message: 'Provide exactly one of `repo_id` or `name`.',
			})
		}
	})

const repoDeleteEffect = Effect.fn('repo-delete.repoDelete')(function* (
	args: InferCapabilitySchema<typeof repoIdentitySchema>,
	ctx: CapabilityContext,
) {
	yield* Effect.try({
		try: () => requireMcpUser(ctx.callerContext),
		catch: (error) => error,
	})
	const ownerId = ownerIdFromCaller(ctx.callerContext)
	const { userRepo, source } = yield* resolveOwnedUserRepo({
		db: ctx.env.APP_DB,
		userId: ownerId,
		args,
	})
	if (source.entity_kind !== 'repo') {
		return yield* Effect.fail(
			new McpCallerError(
				'This source is no longer a plain repo. It may have been promoted to a package.',
			),
		)
	}
	const cleanup = yield* legacy('cleanupArtifactReposForSource', () =>
		cleanupArtifactReposForSource({
			env: ctx.env,
			userId: ownerId,
			sourceId: source.id,
		}),
	).pipe(
		Effect.match({
			onSuccess: () => 'ok' as const,
			onFailure: () => 'failed' as const,
		}),
	)
	yield* legacy('deleteEntitySource', () =>
		deleteEntitySource(ctx.env, {
			id: source.id,
			userId: ownerId,
		}),
	).pipe(Effect.catch(() => Effect.succeed(undefined)))
	yield* legacy('deleteUserRepo', () =>
		deleteUserRepo(ctx.env.APP_DB, {
			userId: ownerId,
			repoId: userRepo.id,
		}),
	)
	return {
		ok: true as const,
		repo_id: userRepo.id,
		artifacts_cleanup: cleanup,
		...(cleanup === 'failed'
			? {
					warning:
						'The Artifacts repo could not be removed and may still exist; account retention lanes will retry cleanup.',
				}
			: {}),
	}
})

export const repoDeleteCapability = defineDomainCapability(
	capabilityDomainNames.repo,
	{
		name: 'repoDelete',
		walletGuard: 'repo_change',
		contextRuns: 'deny',
		orgPermission: 'package:delete',
		description:
			'Delete a plain repo in the org this connection is bound to. Removes the user_repos row, entity_sources mapping, and Artifacts repo (best-effort).',
		keywords: ['repo', 'delete', 'plain', 'remove'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: repoIdentitySchema,
		outputSchema: z.object({
			ok: z.literal(true),
			repo_id: z.string(),
			artifacts_cleanup: z.enum(['ok', 'failed']),
			warning: z.string().optional(),
		}),
		handler: (args, ctx) => runEdge(repoDeleteEffect(args, ctx)),
	},
)
