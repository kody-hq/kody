import { expect, test } from 'vitest'
import { prPlatformLanes } from './validate-paths.ts'

test.each([
	['docs/contributing/rollback.md', false, false],
	['tools/ci/test-changes.ts', false, true],
	['.github/workflows/validate.yml', false, true],
	['.github/actions/host-commands/action.yml', true, true],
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
	['pnpm-lock.yaml', true, true],
] as const)(
	'selects native host and dev-runtime lanes for %s',
	(path, native, dev_runtime) => {
		expect(prPlatformLanes([path])).toEqual({ native, dev_runtime })
	},
)
