import { expect, test } from 'vitest'
import {
	prPlatformLanes,
	shadowSelection,
	testsAffectedByBoth,
} from './validate-paths.ts'

test.each([
	['docs/contributing/merge-queue.md', false, false],
	['docs/guides/workflows.md', false, true],
	['packages/worker/app/routes/index.tsx', false, true],
	['packages/cli/test/install.test.ts', true, true],
	['packages/dev-runtime/test/storage-contract.test.ts', true, true],
	['packages/shared/src/storage-kv-contract.fixture.ts', true, true],
	['packages/worker/migrations/1234-test.sql', false, true],
	['packages/desktop/scripts/win-appinstaller.cjs', true, false],
	[
		'packages/jobs-worker/migrations/0008-retire-once-job-schedules.sql',
		false,
		true,
	],
	['packages/mock-servers/cloudflare/wrangler.jsonc', false, true],
	['packages/highlight-worker/wrangler.jsonc', false, true],
	['packages/platform-worker/wrangler.jsonc', false, true],
	['packages/runtime-worker/wrangler.jsonc', false, true],
	['.github/actions/cli-windows/action.yml', true, true],
	['patches/vite+1.0.0.patch', true, true],
	['package-lock.json', true, true],
] as const)(
	'selects Windows and dev-runtime lanes for %s',
	(path, windows, dev_runtime) => {
		expect(prPlatformLanes([path])).toEqual({ windows, dev_runtime })
	},
)

test('shared inputs on either side select the full queue baseline', () => {
	const pr = ['packages/worker/src/server/a.ts']
	const base = ['packages/runtime-worker/src/b.ts']
	expect(shadowSelection(pr, base)).toBe('related')
	for (const path of [
		'package-lock.json',
		'.github/workflows/validate.yml',
		'tools/ci/validate-paths.ts',
		'packages/worker/src/test-support/env.ts',
		'packages/worker/migrations/0090.sql',
	]) {
		expect(shadowSelection([...pr, path], base)).toBe('full')
		expect(shadowSelection(pr, [...base, path])).toBe('full')
	}
})

test('selects tests on both sides even when the changed source paths differ', () => {
	expect(
		testsAffectedByBoth(
			['a.node.test.ts', 'both.node.test.ts'],
			['both.node.test.ts', 'b.node.test.ts'],
			(name) => name,
		),
	).toEqual(['both.node.test.ts'])
})
