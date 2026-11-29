import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { expect, test } from 'vitest'
import {
	getDynamicWorkerEvaluationContext,
	runWithDynamicWorkerEvaluationBudget,
	withDynamicWorkerEvaluationPermit,
} from './dynamic-worker-evaluation-budget.ts'

test('Effect callbacks carry the same Worker Loader budget into nested Promise calls', async () => {
	const result = await runEdge(
		runWithDynamicWorkerEvaluationBudget(() =>
			Effect.gen(function* () {
				const root = getDynamicWorkerEvaluationContext()
				yield* Effect.yieldNow
				const nested = yield* withDynamicWorkerEvaluationPermit(async () => {
					await Promise.resolve()
					return getDynamicWorkerEvaluationContext()
				})
				return { root, nested }
			}),
		),
	)
	expect(result.root).toBeDefined()
	expect(result.nested?.gate).toBe(result.root?.gate)
	expect(result.nested?.depth).toBe(1)
	expect(getDynamicWorkerEvaluationContext()).toBeUndefined()
})
