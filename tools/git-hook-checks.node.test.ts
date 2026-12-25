import { setTimeout } from 'node:timers/promises'
import { expect, test } from 'vitest'
import {
	hookScriptBatches,
	hookScripts,
	nativeHookTestScripts,
	planGitHookChecks,
	runGitHookChecks,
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
		'--dir packages/cli test',
		'--dir packages/desktop test',
	])
	expect(nativeHookTestScripts(['packages/cli/README.md'])).toEqual([])
	expect(nativeHookTestScripts(null, 'linux')).toEqual([
		'test:e2e:ensure',
		'--dir packages/cli test',
		'--dir packages/desktop test',
	])
})

test('Windows pre-push selects the shell-portable CLI Windows suite', () => {
	expect(
		nativeHookTestScripts(['packages/cli/src/local-bundle.ts'], 'win32'),
	).toEqual(['--dir packages/cli test:windows'])
})

test('CLI-only source changes also reach related Vitest selection', async () => {
	const source = 'packages/cli/src/local-bundle.ts'
	const scripts: Array<[string, ReadonlyArray<string> | undefined]> = []
	const ref = 'refs/heads/cli'
	await runGitHookChecks({
		hook: 'pre-push',
		stdin: `${ref} ${'a'.repeat(40)} ${ref} ${'b'.repeat(40)}\n`,
		git: ([command]) => ({
			status: command === 'diff' ? 0 : 1,
			stdout: command === 'diff' ? `${source}\0` : '',
			stderr: '',
		}),
		provenance: { read: () => ({ version: 1, checks: {} }), write: () => {} },
		log: () => {},
		runScript: (script, _cwd, paths) => {
			scripts.push([script, paths])
			return 0
		},
	})
	expect(scripts).toContainEqual([
		'vitest related --project node-unit',
		[source],
	])
	expect(scripts).toContainEqual([
		`--dir packages/cli ${process.platform === 'win32' ? 'test:windows' : 'test'}`,
		undefined,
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

test('a pre-push batch reports every failure and stops later batches', async () => {
	const source = 'packages/worker/src/index.ts'
	const ref = 'refs/heads/topic'
	const finished: Array<string> = []
	const logs: Array<string> = []
	const status = await runGitHookChecks({
		hook: 'pre-push',
		parallel: true,
		stdin: `${ref} ${'a'.repeat(40)} ${ref} ${'b'.repeat(40)}\n`,
		git: ([command]) => ({
			status: command === 'diff' ? 0 : 1,
			stdout: command === 'diff' ? `${source}\0` : '',
			stderr: '',
		}),
		provenance: { read: () => ({ version: 1, checks: {} }), write: () => {} },
		log: (line) => logs.push(line),
		runScript: async (script) => {
			if (script === 'knip') throw new Error('disk full')
			if (script === 'typecheck') await setTimeout(5)
			finished.push(script)
			return script === 'lint' ? 1 : 0
		},
	})
	expect(status).toBe(1)
	expect(finished).toContain('typecheck')
	expect(finished.some((script) => script.startsWith('vitest'))).toBe(false)
	expect(logs).toContain('hook: pnpm run knip threw: Error: disk full')
	expect(logs).toContain('hook: failed pnpm run lint, pnpm run knip')
})

test('full suites never share a batch, and small machines run one script at a time', () => {
	const scripts = [
		'lint',
		'typecheck',
		'test:push',
		'--dir packages/cli test',
		'--dir packages/desktop test',
	]
	expect(hookScriptBatches(scripts, true)).toEqual([
		['lint', 'typecheck'],
		['test:push'],
		['--dir packages/cli test'],
		['--dir packages/desktop test'],
	])
	expect(hookScriptBatches(scripts, false)).toEqual(
		scripts.map((script) => [script]),
	)
})
