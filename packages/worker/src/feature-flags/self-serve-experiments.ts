import * as Effect from 'effect/Effect'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import {
	getFeatureFlagEvaluationsForUser,
	setFeatureFlagUserOverride,
} from '#worker/feature-flags/service.ts'
import {
	selfServeExperiments,
	type SelfServeExperimentId,
} from '#universal/feature-flags/experiments.ts'
import type { FeatureFlagKey } from '#universal/feature-flags/registry.ts'

export const listSelfServeExperimentsForUser = Effect.fn(
	'feature-flags.self-serve-experiments.listSelfServeExperimentsForUser',
)(function* (db: D1Database, userId: number, orgId: string | null = null) {
	const evaluations = yield* getFeatureFlagEvaluationsForUser(
		db,
		userId,
		orgId ? { orgId } : null,
	)
	return selfServeExperiments.map((experiment) => {
		const evaluation = evaluations[experiment.flagKey]
		return {
			id: experiment.id,
			title: experiment.title,
			summary: experiment.summary,
			stage: experiment.stage,
			docsPath: `/docs/${experiment.docsSlug}`,
			enabled: evaluation.enabled,
			choice: evaluation.source === 'override' ? 'you' : 'kody',
			orgSection: 'orgSection' in experiment ? experiment.orgSection : null,
		}
	})
})

/**
 * Turning an experiment off writes an explicit `false` override, so a later
 * audience or rollout change does not turn it back on for this person.
 */
export const setSelfServeExperimentForUser = Effect.fn(
	'feature-flags.self-serve-experiments.setSelfServeExperimentForUser',
)(function* (
	db: D1Database,
	input: { userId: number; id: SelfServeExperimentId; enabled: boolean },
) {
	const experiment = selfServeExperiments.find((entry) => entry.id === input.id)
	if (!experiment)
		return yield* Effect.fail(new Error(`Unknown experiment: ${input.id}`))
	const linked: ReadonlyArray<FeatureFlagKey> =
		'linkedFlagKeys' in experiment ? experiment.linkedFlagKeys : []
	for (const key of [experiment.flagKey, ...linked]) {
		yield* setFeatureFlagUserOverride(db, {
			key,
			userId: input.userId,
			enabled: input.enabled,
			updatedBy: input.userId,
		})
	}
	return experiment
})

/** Numeric user id for a request actor (stable person id), or null. */
export const readUserIdForPerson = Effect.fn(
	'feature-flags.self-serve-experiments.readUserIdForPerson',
)(function* (db: D1Database, personId: string) {
	const row = yield* d1(
		'feature-flags.self-serve-experiments.readUserIdForPerson.first',
		() =>
			db
				.prepare(
					`SELECT id FROM users WHERE stable_user_id = ? AND deleted_at IS NULL`,
				)
				.bind(personId)
				.first<{ id: number }>(),
	)
	return row?.id ?? null
})
