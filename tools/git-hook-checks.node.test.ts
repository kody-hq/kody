import { expect, test } from 'vitest'
import {
	hookScripts,
	targetedTestCommands,
	planGitHookChecks,
	runGitHookChecks,
} from './git-hook-checks.ts'

test('native changes select files and only install browsers when needed', () => {
	const commands = targetedTestCommands([
		'packages/cli/test/local-bundle.test.ts',
		'packages/desktop/test/alerts.test.cjs',
	])
	expect(
		commands.filter(({ script }) => script.startsWith('node ')),
	).toMatchObject([
		{
			script: 'node tools/targeted-tests.ts cli',
			paths: ['test/local-bundle.test.ts'],
		},
		{
			script: 'node tools/targeted-tests.ts desktop',
			paths: ['test/alerts.test.cjs'],
		},
	])
	expect(commands.some(({ script }) => script === 'test:e2e:ensure')).toBe(
		false,
	)
	expect(
		targetedTestCommands(['packages/cli/test/app-check-run.test.ts']),
	).toContainEqual({ script: 'test:e2e:ensure', paths: [] })
	expect(targetedTestCommands(['packages/cli/README.md'])).toEqual([])
})

async function push(paths: Array<string> | null, fail = '') {
	const scripts: Array<[string, ReadonlyArray<string> | undefined]> = []
	const logs: Array<string> = []
	const ref = 'refs/heads/feature'
	const status = await runGitHookChecks({
		hook: 'pre-push',
		stdin: ref + ' ' + 'a'.repeat(40) + ' ' + ref + ' ' + 'b'.repeat(40) + '\n',
		git: ([command]) => ({
			status: command === 'diff' && paths ? 0 : 1,
			stdout: command === 'diff' && paths ? paths.join('\0') + '\0' : '',
			stderr: '',
		}),
		provenance: { read: () => ({ version: 1, checks: {} }), write: () => {} },
		log: (message) => logs.push(message),
		runScript: (script, _cwd, selected) => {
			scripts.push([script, selected])
			return script === fail ? 7 : 0
		},
	})
	return { scripts, status, logs }
}

test.each([
	['package.json', 'tools/check-installed-lockfile.node.test.ts'],
	['pnpm-lock.yaml', 'tools/ci/pnpm-install-cache.node.test.ts'],
	[
		'packages/worker/migrations/0200-test.sql',
		'tools/check-migrations.node.test.ts',
	],
	['vitest.config.ts', 'tools/unit-test-projects.node.test.ts'],
	['.github/workflows/validate.yml', 'tools/ci/validate-shards.node.test.ts'],
	['packages/worker/client/notes.css', 'packages/worker/client/notes.css'],
])(
	'pre-push targets %s without losing other changed tests',
	async (path, expected) => {
		const edited = 'tools/ci/ship-evidence.node.test.ts'
		const { scripts, status } = await push([path, edited])
		expect(status).toBe(0)
		expect(scripts.map(([script]) => script)).not.toContain('test:push')
		expect(scripts).toContainEqual([
			'vitest related --project node-unit',
			expect.arrayContaining([edited, expected]),
		])
	},
)

test('asset-only changes never trigger full suites and an unreadable range blocks the push', async () => {
	const asset = await push(['packages/worker/public/logo.png'])
	expect(asset.scripts.map(([script]) => script)).not.toContain('test:push')
	const broken = await push(null)
	expect(broken.status).toBe(1)
	expect(broken.scripts).toEqual([])
	expect(broken.logs.join(' ')).toContain('Fetch the remote')
	const failed = await push(
		['packages/worker/src/file.ts'],
		'vitest related --project node-unit',
	)
	expect(failed.status).toBe(7)
	expect(failed.scripts.at(-1)?.[0]).toBe('vitest related --project node-unit')
})

test('CLI-only source changes also reach related Vitest selection', async () => {
	const source = 'packages/cli/src/local-bundle.ts'
	const { scripts } = await push([source])
	expect(scripts).toContainEqual([
		'vitest related --project node-unit',
		[source],
	])
	expect(scripts).toContainEqual([
		'node tools/targeted-tests.ts cli',
		['test/local-bundle.test.ts'],
	])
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
