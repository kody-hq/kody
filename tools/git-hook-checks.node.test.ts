import { expect, test } from 'vitest'
import {
	hookScripts,
	nativeHookTestScripts,
	planGitHookChecks,
} from './git-hook-checks.ts'

test('pre-push paths select native CLI and desktop test suites once each', () => {
	expect(
		nativeHookTestScripts(
			[
				'packages/cli/package.json',
				'packages/cli/test/cli.test.ts',
				'packages/desktop/main.cjs',
				'packages/worker/src/index.ts',
			],
			'linux',
		),
	).toEqual([
		'test:e2e:ensure',
		'test --workspace packages/cli',
		'test --workspace packages/desktop',
	])
	expect(nativeHookTestScripts(['packages/cli/README.md'])).toEqual([])
	expect(nativeHookTestScripts(null, 'linux')).toEqual([
		'test:e2e:ensure',
		'test --workspace packages/cli',
		'test --workspace packages/desktop',
	])
})

test('Windows pre-push selects the shell-portable CLI Windows suite', () => {
	expect(
		nativeHookTestScripts(['packages/cli/src/local-bundle.ts'], 'win32'),
	).toEqual(['test:windows --workspace packages/cli'])
})

test('pre-commit scans open pull request migration prefixes only for migration changes', () => {
	const cases = [
		{ paths: ['packages/worker/src/index.ts'], scan: false },
		{ paths: ['packages/worker/migrations/0400-example.sql'], scan: true },
		{
			paths: ['tools/migration-ledger/0400-example.sql.sha256'],
			scan: true,
		},
		{ paths: ['tools/check-migrations.ts'], scan: true },
	]
	expect(
		cases.map(({ paths }) => ({
			paths,
			scan: hookScripts(
				planGitHookChecks({ hook: 'pre-commit', paths }),
			).includes('migrations:check'),
		})),
	).toEqual(cases)
	expect(
		hookScripts(
			planGitHookChecks({
				hook: 'pre-commit',
				paths: ['packages/worker/src/index.ts'],
			}),
		),
	).toContain('node tools/check-migrations.ts --skip-open-pull-requests')
})
