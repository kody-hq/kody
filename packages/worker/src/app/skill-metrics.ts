import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { listSavedPackagesWithCommunityProvenanceByUserId } from '#worker/package-registry/repo.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import {
	type CallerSkillsCatalog,
	loadCallerSkillsCatalog,
} from '#mcp/skills/skills-catalog.ts'
import { runLogRpc } from '#worker/run-records/service.ts'
import type { SkillMetrics } from '#universal/skill-metrics.ts'

export const loadSkillMetrics = Effect.fn('skill-metrics.loadSkillMetrics')(
	function* (input: {
		env: Env
		callerContext: McpCallerContext
		catalog?: CallerSkillsCatalog
		failOnError?: boolean
	}): Effect.fn.Return<SkillMetrics, unknown> {
		const catalog =
			input.catalog ??
			(yield* legacy('skills-catalog.loadCallerSkillsCatalog', () =>
				loadCallerSkillsCatalog({
					...input,
					failOnError: input.failOnError ?? true,
				}),
			))
		const request = input.callerContext.request
		if (!request)
			return yield* Effect.fail(
				new Error('Skill metrics require an organization.'),
			)
		const [access, records] = yield* Effect.all(
			[
				legacy('authorize.computeEffectivePermissions', () =>
					computeEffectivePermissions({ env: input.env, request }),
				),
				legacy('repo.listSavedPackagesWithCommunityProvenanceByUserId', () =>
					listSavedPackagesWithCommunityProvenanceByUserId(input.env.APP_DB, {
						userId: request.org.id,
					}),
				),
			],
			{ concurrency: 'unbounded' },
		)
		const packageIds = records
			.filter(
				(record) =>
					checkPermission(access, 'package:read', packageResource(record))
						.allowed,
			)
			.map((record) => record.id)
		const summary = yield* Effect.gen(function* () {
			const arg0 = {
				since: new Date(
					(yield* Clock.currentTimeMillis) - 30 * 86400000,
				).toISOString(),
				packageIds,
			}
			return yield* durableObject(
				'skill-metrics.loadSkillMetrics.skillReadSummary',
				() =>
					runLogRpc({
						env: input.env,
						userId: request.org.id,
					}).skillReadSummary(arg0),
			).pipe(Effect.mapError(outboundCause))
		})
		return {
			...summary,
			skillCount: catalog.reduce((n, pkg) => n + pkg.index.skills.length, 0),
			packageCount: catalog.length,
		}
	},
)
