import { expect, test } from 'vitest'
import { hookScripts, planGitHookChecks } from './git-hook-checks.ts'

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
