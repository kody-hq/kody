import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { expect, test } from 'vitest'
import {
	needsNodeFork,
	nodeForkTestFiles,
	nodeTestGlobs,
	unitTestFiles,
} from './node-test-pool.ts'
import { nodeUnitTestArgs } from './run-node-tests.ts'
import { workersUnitTestArgs } from './run-workers-tests.ts'
import { unitTestProjectArgs, unitTestSuite } from './unit-test-projects.ts'
import { workersRuntimeTestFiles } from './workers-runtime-test-files.ts'
import { rootDir, sharedTestExclude } from '../vitest-shared.ts'

type ListedFile = { file: string; projectName: string }

function listFiles(suite: string): Array<ListedFile> {
	const files: Array<ListedFile> = JSON.parse(
		execFileSync(
			process.execPath,
			[
				'node_modules/vitest/vitest.mjs',
				'list',
				'--filesOnly',
				'--json',
				...unitTestProjectArgs(suite),
			],
			{ cwd: rootDir, encoding: 'utf8' },
		),
	)
	return files.map(({ file, projectName }) => ({
		file: relative(rootDir, file).replaceAll('\\', '/'),
		projectName,
	}))
}

function sortedFiles(globs: ReadonlyArray<string>) {
	return unitTestFiles(rootDir, globs, sharedTestExclude).sort()
}

test('routes process APIs and subprocess imports to forks, not isolated state', () => {
	for (const source of [
		'process.chdir(dir)',
		'process.exit(1)',
		'process["kill"](pid)',
		"process.once('SIGUSR2', handler)",
		'const { exit } = process',
		"import { spawn } from 'node:child_process'",
		"await import('child_process')",
	])
		expect(needsNodeFork(source)).toBe(true)
	for (const source of [
		'process.env.KEY = "test"',
		'process.cwd()',
		'process.exitCode',
	]) {
		expect(needsNodeFork(source)).toBe(false)
	}
})

test('collects every Node file once and routes process-sensitive files to forks', () => {
	const files = listFiles('node-unit')
	expect(files.map(({ file }) => file).sort()).toEqual(
		sortedFiles(nodeTestGlobs),
	)
	expect(
		files
			.filter(({ projectName }) => projectName === 'node-unit')
			.map(({ file }) => file)
			.sort(),
	).toEqual(nodeForkTestFiles(rootDir, sharedTestExclude).sort())
	expect(
		files.some(({ projectName }) => projectName === 'node-unit-threads'),
	).toBe(true)
})

test('collects every Workers file once and only opts exact reviewed paths out of real startup', () => {
	const files = listFiles('workers-unit')
	expect(files.map(({ file }) => file).sort()).toEqual(
		sortedFiles(['**/*.workers.test.ts']),
	)
	expect(workersRuntimeTestFiles.length).toBeGreaterThan(0)
	expect(
		files
			.filter(({ projectName }) => projectName === 'workers-unit-runtime')
			.map(({ file }) => file)
			.sort(),
	).toEqual([...workersRuntimeTestFiles].sort())
	expect(files).toContainEqual({
		file: 'packages/worker/src/worker-entrypoint-startup.workers.test.ts',
		projectName: 'workers-unit',
	})
})

test('each CI shard runs both projects under the existing suite artifact key', () => {
	for (const [suite, variant, args] of [
		['node-unit', 'node-unit-threads', nodeUnitTestArgs('2/3')],
		['workers-unit', 'workers-unit-runtime', workersUnitTestArgs('2/3')],
	] as const) {
		expect(args).toEqual([
			'run',
			'--project',
			suite,
			'--project',
			variant,
			'--shard',
			'2/3',
		])
		expect(unitTestSuite(variant)).toBe(suite)
	}
})

test('the capabilities manifest generator selects both Node pools', () => {
	const manifest = JSON.parse(
		readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
	)
	const command = manifest.scripts['capabilities:manifest']
	expect(command).toContain('vitest run --project "node-unit*"')
	expect(command).not.toContain('--config')
})
