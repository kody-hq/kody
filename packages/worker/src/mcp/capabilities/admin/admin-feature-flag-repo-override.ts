// effect-edge: capability handlers return Promises to the MCP capability registry
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	clearFeatureFlagRepoOverride,
	evaluateRepoFeatureFlag,
	listFeatureFlagRepoOverrides,
	setFeatureFlagRepoOverride,
} from '#worker/feature-flags/repo-flags.ts'
import {
	getEntitySourceById,
	getEntitySourceByEntity,
} from '#worker/repo/entity-sources.ts'
import { getUserRepoByIdInAnyOrg } from '#worker/repo/user-repos.ts'
import {
	adminCapabilityAccess,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { assertFeatureFlagKey } from './feature-flag-shared.ts'

const sourceIdSchema = z
	.string()
	.min(1)
	.describe(
		'Repo source id (entity_sources.id, the {id} in a /git/sources/{id}.git remote) or the repo_id from repoList. Either resolves to the same live repo.',
	)

const repoOverrideSchema = z.object({
	sourceId: z.string(),
	enabled: z.boolean(),
	updatedByStableUserId: z.string().nullable(),
	updatedAt: z.string(),
})

const repoEvaluationSchema = z.object({
	enabled: z.boolean(),
	source: z.enum(['override', 'org', 'global', 'rollout', 'default']),
	repoOverride: z.boolean(),
})

const getRepoSourceByRepoId = Effect.fn(
	'admin-feature-flag-repo-override.getRepoSourceByRepoId',
)(function* (db: D1Database, repoId: string) {
	const repo = yield* legacy('getUserRepoByIdInAnyOrg', () =>
		getUserRepoByIdInAnyOrg(db, repoId),
	)
	if (!repo) return null
	return yield* legacy('getEntitySourceByEntity', () =>
		getEntitySourceByEntity(db, {
			userId: repo.userId,
			entityKind: 'repo',
			entityId: repo.id,
		}),
	)
})

function repoIdForSource(source: EntitySourceRow) {
	return source.entity_kind === 'repo' ? source.entity_id : null
}

const requireLiveSource = Effect.fn(
	'admin-feature-flag-repo-override.requireLiveSource',
)(function* (db: D1Database, id: string) {
	const source =
		(yield* legacy('getEntitySourceById', () => getEntitySourceById(db, id))) ??
		(yield* getRepoSourceByRepoId(db, id))
	if (!source) {
		return yield* Effect.fail(
			new McpCallerError(
				`No live repo source with source id or repo_id ${id}.`,
			),
		)
	}
	return source
})

const overrideInputSchema = z
	.object({
		key: z.string().min(1).describe('Feature flag key from the code registry.'),
		sourceId: sourceIdSchema,
		enabled: z
			.boolean()
			.optional()
			.describe(
				'Allowlist state for this repo. Required unless clear is true.',
			),
		clear: z
			.boolean()
			.optional()
			.describe(
				'When true, remove the repo allowlist row instead of setting it.',
			),
	})
	.superRefine((value, context) => {
		const clear = value.clear === true
		if (clear && value.enabled !== undefined) {
			context.addIssue({
				code: 'custom',
				message: 'Do not provide enabled when clear is true.',
				path: ['enabled'],
			})
		}
		if (!clear && value.enabled === undefined) {
			context.addIssue({
				code: 'custom',
				message:
					'Provide enabled when setting a repo override, or clear: true.',
				path: ['enabled'],
			})
		}
	})

export const adminFeatureFlagRepoOverrideCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminFeatureFlagRepoOverride',
		contextRuns: 'deny',
		description:
			'Set or clear a per-repo feature flag allowlist row (repo-scoped flags such as repo-push-queue) by repo source id or repo_id (output echoes both). The repo row wins over owner overrides, rollout, and audience. Returns the repo evaluation and the flag repo allowlist. Admin-only; never returns user content.',
		keywords: [
			'admin',
			'feature flags',
			'flags',
			'override',
			'per-repo',
			'allowlist',
			'repo',
			'push queue',
		],
		inputSchema: overrideInputSchema,
		outputSchema: z.object({
			key: z.string(),
			sourceId: z.string(),
			repoId: z.string().nullable(),
			cleared: z.boolean(),
			evaluation: repoEvaluationSchema,
			repoOverrides: z.array(repoOverrideSchema),
		}),
		handler(args, ctx: CapabilityContext) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminFeatureFlagRepoOverride',
					Effect.gen(function* () {
						const key = assertFeatureFlagKey(args.key)
						const db = ctx.env.APP_DB
						const source = yield* requireLiveSource(db, args.sourceId)
						const clear = args.clear === true
						if (clear) {
							const cleared = yield* legacy(
								'clearFeatureFlagRepoOverride',
								() =>
									clearFeatureFlagRepoOverride(db, {
										key,
										sourceId: source.id,
									}),
							)
							if (!cleared) {
								return yield* Effect.fail(
									new McpCallerError(
										`No repo override exists for feature flag "${key}" and source ${source.id}.`,
									),
								)
							}
						} else {
							const admin = yield* resolveActingAdminPerson(ctx)
							yield* legacy('setFeatureFlagRepoOverride', () =>
								setFeatureFlagRepoOverride(db, {
									key,
									sourceId: source.id,
									enabled: args.enabled === true,
									updatedByStableUserId: admin.stableUserId,
								}),
							)
						}
						return {
							key,
							sourceId: source.id,
							repoId: repoIdForSource(source),
							cleared: clear,
							evaluation: yield* legacy('evaluateRepoFeatureFlag', () =>
								evaluateRepoFeatureFlag(db, key, {
									sourceId: source.id,
									ownerId: source.user_id,
								}),
							),
							repoOverrides: yield* legacy('listFeatureFlagRepoOverrides', () =>
								listFeatureFlagRepoOverrides(db, key),
							),
						}
					}),
					{
						successReason: ({ key, sourceId, cleared, evaluation }) =>
							`key=${key};source=${sourceId};cleared=${cleared};enabled=${evaluation.enabled}`,
					},
				),
			)
		},
	},
)

export const adminFeatureFlagRepoCheckCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminFeatureFlagRepoCheck',
		contextRuns: 'deny',
		description:
			'Evaluate a repo-scoped feature flag (such as repo-push-queue) for one repo (source id or repo_id; output echoes both) and list the flag repo allowlist. Shows whether the repo is on and which rule decided it (override, global, rollout, default). Admin-only; never returns user content.',
		keywords: [
			'admin',
			'feature flags',
			'flags',
			'per-repo',
			'allowlist',
			'repo',
			'push queue',
			'check',
		],
		inputSchema: z.object({
			key: z
				.string()
				.min(1)
				.describe('Feature flag key from the code registry.'),
			sourceId: sourceIdSchema,
		}),
		outputSchema: z.object({
			key: z.string(),
			sourceId: z.string(),
			repoId: z.string().nullable(),
			evaluation: repoEvaluationSchema,
			repoOverrides: z.array(repoOverrideSchema),
		}),
		handler(args, ctx: CapabilityContext) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminFeatureFlagRepoCheck',
					Effect.gen(function* () {
						const key = assertFeatureFlagKey(args.key)
						const db = ctx.env.APP_DB
						const source = yield* requireLiveSource(db, args.sourceId)
						return {
							key,
							sourceId: source.id,
							repoId: repoIdForSource(source),
							evaluation: yield* legacy('evaluateRepoFeatureFlag', () =>
								evaluateRepoFeatureFlag(db, key, {
									sourceId: source.id,
									ownerId: source.user_id,
								}),
							),
							repoOverrides: yield* legacy('listFeatureFlagRepoOverrides', () =>
								listFeatureFlagRepoOverrides(db, key),
							),
						}
					}),
					{
						successReason: ({ key, sourceId, evaluation }) =>
							`key=${key};source=${sourceId};enabled=${evaluation.enabled}`,
					},
				),
			)
		},
	},
)
