import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { createDurableObjectState } from '#worker/test-support/repo-session-do.ts'
import { putStagedJson } from './chunked-kv-staging.ts'
import { RepoSession } from './repo-session-do.ts'

test('isolated credential checks from a previous origin still run against staged files', async () => {
	const stagingKey = 'repo-checks-staging:v1:user-1:legacy-credentials'
	const { kv } = createMemoryKvNamespace()
	await putStagedJson({
		kv,
		key: stagingKey,
		expirationTtl: 60,
		value: {
			sourceFiles: {
				'package.json':
					'{"name":"@kody/demo","exports":{".":"./index.ts"},"kody":{"id":"demo","description":"Demo"}}',
				'index.ts': "export { default } from 'kody:@owner/dependency'",
			},
		},
	})
	const repo = new RepoSession(createDurableObjectState(), {
		BUNDLE_ARTIFACTS_KV: kv,
	} as Env)
	const common = { stagingKey, userId: ownerIdFromStored('user-1') }
	const planned = await repo.runIsolatedCheckPhase({
		...common,
		phase: 'credentials-plan',
		maxChunkAstNodes: 1000,
		stampOnly: true,
	})
	expect(planned.ok).toBe(true)
	const plan = planned.credentialPlan
	if (!plan || !('stamp' in plan))
		throw new Error('Expected a credential plan.')
	expect(plan.dependencyChunks).toEqual([['index.ts']])
	expect(plan.stamp.chunks.flat().map((item) => item.path)).toContain(
		'index.ts',
	)
	await expect(
		repo.runIsolatedCheckPhase({
			...common,
			phase: 'credentials-chunk',
			chunk: {
				view: 'stamp',
				modulePaths: plan.stamp.modulePaths,
				serverPaths: plan.stamp.serverPaths,
				visit: plan.stamp.chunks.flat(),
				fetchBodies: true,
			},
		}),
	).resolves.toMatchObject({
		ok: true,
		credentialChunkModules: [
			expect.objectContaining({ stamp: expect.any(Object) }),
		],
	})
	await expect(
		repo.runIsolatedCheckPhase({
			...common,
			phase: 'credentials-stamp-imports',
			paths: ['index.ts'],
		}),
	).resolves.toMatchObject({
		ok: true,
		credentialDependencyNames: ['@owner/dependency'],
	})
})
