import { expect, test } from 'vitest'
import {
	planBuild,
	selectBuilder,
	verifyBatch,
	verifyBuildTargets,
} from './build-contract.ts'
import { createPublishBuildPlan } from './build-plan.ts'

test('one committed manifest produces the same checkpoint for all three builders without credentials', async () => {
	const plan = await createPublishBuildPlan({
		manifestPath: 'package.json',
		bytes: new TextEncoder().encode(
			JSON.stringify({
				name: '@fixture/demo',
				exports: { '.': './index.ts' },
				kody: { id: 'demo', description: 'Test' },
			}),
		),
	})
	const request = await planBuild({ packageId: 'test', commit: 'abc' }, plan)
	const targets = plan.artifactTargets
	expect(targets.length).toBeGreaterThan(1)
	for (const route of [
		{ kind: 'cloud' },
		{ kind: 'context', buildId: 'mac' },
		{ kind: 'provider', buildId: 'ci' },
	] as const) {
		const build = selectBuilder(request, route)
		expect(build).toEqual({
			...request,
			builder: route.kind,
			buildId: expect.any(String),
		})
		await verifyBuildTargets(build, [...targets].reverse())
		await expect(
			verifyBuildTargets(build, [...targets, targets[0]!]),
		).rejects.toThrow(/targets changed/)
		const good = targets.map((target) => ({ target, ok: true, kvKey: 'key' }))
		verifyBatch(targets, good, build)
		for (const wrong of [
			[...good, good[0]!],
			[{ ...good[0]!, kvKey: null }, ...good.slice(1)],
			[{ ...good[0]!, skipped: true }, ...good.slice(1)],
			[
				{ ...good[0]!, target: { ...targets[0]!, entryPoint: 'other.ts' } },
				...good.slice(1),
			],
		]) {
			expect(() => verifyBatch(targets, wrong, build)).toThrow(
				/did not confirm/,
			)
		}
	}
})
