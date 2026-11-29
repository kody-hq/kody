import * as Effect from 'effect/Effect'
import { expect, test, vi } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { runPackageCheckArtifactBuild } from './package-check-artifact-build.ts'

test('a package without runtime entrypoints does not invoke the staged runner', async () => {
	const runner = {
		touch: vi.fn(),
		run: vi.fn(),
		stage: vi.fn(),
		buildCheck: vi.fn(),
		reuseScan: vi.fn(),
		discard: vi.fn(),
	}
	const result = await Effect.runPromise(
		runPackageCheckArtifactBuild({
			runner,
			stagingKey: 'build-1',
			manifestContent: JSON.stringify({
				name: '@demo/test',
				version: '1.0.0',
				kody: { description: 'Package without entrypoints' },
			}),
			userId: ownerIdFromStored('user-1'),
			baseUrl: 'https://example.test',
		}),
	)
	expect(result).toEqual({
		kind: 'bundle',
		ok: true,
		message: 'No runtime artifacts to build: the package has no entry points.',
	})
	expect(runner.reuseScan).not.toHaveBeenCalled()
	expect(runner.buildCheck).not.toHaveBeenCalled()
})
