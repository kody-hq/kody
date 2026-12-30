import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { basename } from 'node:path'
import { runTargetedTests } from '../git-hook-checks.ts'
import { changedPaths, comparisonBase } from './validate-paths.ts'

export function browserTests(paths: Array<string>, tracked: Set<string>) {
	const tests = new Set<string>()
	for (const path of paths) {
		if (path.startsWith('e2e/ui-verify/')) continue
		if (/^e2e\/.+\.spec\.ts$/.test(path) && tracked.has(path)) {
			tests.add(path)
			continue
		}
		if (
			!/^(?:packages\/worker\/(?:client|start|public)\/|e2e\/|playwright\.config\.ts$)/.test(
				path,
			) ||
			/\.node\.test\.tsx?$/.test(path)
		)
			continue
		tests.add('e2e/smoke.spec.ts')
		const name = basename(path).replace(/\.[^.]+$/, '')
		const spec = 'e2e/' + name + '.spec.ts'
		if (tracked.has(spec)) tests.add(spec)
	}
	return [...tests].sort()
}

export function browserFilters(files: Array<string>) {
	if (!files.length) throw new Error('No targeted browser files selected.')
	return files.map(
		(file) => '/' + file.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&') + '$',
	)
}

if (import.meta.main) {
	const git = (...args: Array<string>) =>
		execFileSync('git', args, { encoding: 'utf8' }).trimEnd()
	const base = comparisonBase(process.env.MIGRATION_VALIDATION_BASE)
	const paths = changedPaths(base, 'HEAD')
	const tracked = new Set(git('ls-files', '-z', '--', 'e2e').split('\0'))
	const specs = browserTests(paths, tracked)
	if (process.argv[2] === 'browser') {
		execFileSync(
			process.execPath,
			[
				'node_modules/@playwright/test/cli.js',
				'test',
				...browserFilters(specs),
			],
			{ stdio: 'inherit' },
		)
	} else {
		const output = process.env.GITHUB_OUTPUT
		if (!output) throw new Error('Missing GITHUB_OUTPUT.')
		const tree = git('rev-parse', 'HEAD^{tree}')
		console.log(
			'Selecting tests for ' + paths.length + ' paths against ' + base,
		)
		await runTargetedTests(paths)
		const mcp = paths.some((file) =>
			/^(?:packages\/worker\/src\/mcp\/|.*\.mcp-e2e\.test\.|tools\/mcp-|vitest\.mcp)/.test(
				file,
			),
		)
		const runtime = paths.some((file) =>
			/^packages\/(?:dev-runtime\/|cli\/(?:src|test)\/dev[-./])/.test(file),
		)
		const ui = paths.some((file) =>
			/^(?:e2e\/ui-verify\/|tools\/ui-verify|playwright\.ui-verify)/.test(file),
		)
		appendFileSync(
			output,
			[
				'tree=' + tree,
				'browser=' + Boolean(specs.length),
				'mcp=' + mcp,
				'runtime=' + runtime,
				'ui=' + ui,
				'',
			].join('\n'),
		)
	}
}
