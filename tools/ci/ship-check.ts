import { execFileSync } from 'node:child_process'
import { mkdtempDisposableSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import { resolvePnpmCommand } from '../node-runtime.ts'
import { startCheck } from './ship-unit-results.ts'
import {
	stagedScope,
	scopeLine,
	isShipTest,
	trackedTests,
} from './ship-evidence.ts'

type Scope = ReturnType<typeof stagedScope>

export function checkPlan(scope: Scope, extra: Array<string>) {
	const { base, tree, changedFiles, eligible, docsOnly } = scope
	if (!eligible)
		throw new Error('This change needs standard GitHub validation.')
	const selected = [...new Set([...changedFiles.filter(isShipTest), ...extra])]
	if (!selected.every(isShipTest))
		throw new Error('Choose repository-relative test files.')
	const tests = selected.filter((file) => !file.endsWith('.spec.ts'))
	const browser = selected.filter((file) => file.endsWith('.spec.ts'))
	const commands: Array<Array<string>> = [
		['exec', 'oxfmt', '--check', '--', ...changedFiles],
	]
	const code = changedFiles.filter((file) => /\.tsx?$/.test(file))
	if (code.length) commands.push(['exec', 'oxlint', '--', ...code])
	if (changedFiles.some((file) => file.startsWith('docs/')))
		commands.push(['run', 'docs:check'])
	const targets = new Set<string>()
	for (const path of code) {
		// Start imports client modules. Component tests have a separate tsconfig.
		if (path.startsWith('packages/worker/')) {
			targets.add('worker:typecheck-start')
			targets.add('worker:typecheck-start-tests')
		}
		if (path.startsWith('packages/worker/client/'))
			targets.add('worker:typecheck-client-test')
		if (path.startsWith('e2e/')) targets.add('tools:typecheck')
	}
	for (const target of targets) commands.push(['exec', 'nx', 'run', target])
	const command = [
		'pnpm run ship:check --base',
		base,
		...selected.map((path) => '--test ' + path),
	].join(' ')
	return {
		base,
		tree,
		changedFiles,
		tests,
		browser,
		commands,
		command,
		needsTest: !docsOnly && !selected.length,
	}
}

export function checkReport(files: Array<string>, passed: Array<string>) {
	if (!files.length || files.some((file) => !passed.includes(file)))
		throw new Error(
			'Missing, partial or skipped test results. Keep standard GitHub validation.',
		)
}

function runChecks(plan: ReturnType<typeof checkPlan>) {
	if (plan.needsTest)
		throw new Error('Select the affected tests with --test before signing.')
	const env = { ...process.env, CI: '1' } as NodeJS.ProcessEnv
	// Run the selected files in full, against this checkout.
	for (const name of [
		'PLAYWRIGHT_BASE_URL',
		'E2E_SHARD',
		'NODE_TEST_SHARD',
		'WORKERS_TEST_SHARD',
		'KODY_WORKERS_TEST_GROUP',
		'KODY_UNIT_TEST_SHARD_SLOTS',
	])
		delete env[name]
	const run = (args: Array<string>) =>
		execFileSync(resolvePnpmCommand(), args, { env, stdio: 'inherit' })
	for (const args of plan.commands) run(args)
	using scratch = mkdtempDisposableSync(join(tmpdir(), 'ship-results-'))
	if (plan.tests.length) {
		const output = join(scratch.path, 'unit.json')
		run([
			'exec',
			'vitest',
			'run',
			'--retry=0',
			'--reporter=default',
			'--reporter=json',
			'--outputFile.json=' + output,
			...plan.tests,
		])
		const report = JSON.parse(readFileSync(output, 'utf8')) as {
			testResults: Array<{
				name: string
				assertionResults: Array<{ status: string }>
			}>
		}
		checkReport(
			plan.tests,
			report.testResults
				.filter(
					(file) =>
						file.assertionResults.length &&
						file.assertionResults.every((t) => t.status === 'passed'),
				)
				.map((file) => relative(process.cwd(), file.name)),
		)
	}
	if (plan.browser.length) {
		const output = join(scratch.path, 'browser.json')
		env.PLAYWRIGHT_JSON_OUTPUT_FILE = output
		run([
			'exec',
			'playwright',
			'test',
			'--retries=0',
			'--reporter=list,json',
			...plan.browser.map((file) => file.replaceAll('.', '\\.') + '$'),
		])
		const report = JSON.parse(readFileSync(output, 'utf8')) as {
			stats: {
				skipped: number
				flaky: number
				unexpected: number
				expected: number
			}
			suites: Array<{ file: string }>
		}
		const { skipped, flaky, unexpected, expected } = report.stats
		checkReport(
			plan.browser,
			skipped || flaky || unexpected || !expected
				? []
				: report.suites.map((s) => 'e2e/' + s.file),
		)
	}
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			base: { type: 'string' },
			test: { type: 'string', multiple: true },
			plan: { type: 'boolean' },
		},
	})
	const cwd = process.cwd()
	const finishCheck = values.plan ? undefined : startCheck(cwd)
	const scope = stagedScope(cwd, values.base ?? '')
	if (values.plan && !scope.eligible) {
		console.log(JSON.stringify({ ...scope, validation: 'standard' }, null, 2))
		process.exit(0)
	}
	const plan = checkPlan(scope, values.test ?? [])
	if (!trackedTests(cwd, scope.tree, [...plan.tests, ...plan.browser]))
		throw new Error('Select tests present in the staged tree.')
	if (values.plan) {
		const branch = execFileSync('git', ['branch', '--show-current'], {
			encoding: 'utf8',
		}).trim()
		const guide = {
			repo: 'kody-hq/kody',
			branch,
			targetBranch: 'main',
			range: plan.base + '..' + plan.tree,
			changedFiles: plan.changedFiles,
			risk: scope.docsOnly ? 'low' : 'medium',
			brief: true,
			config: {
				checks: [plan.command],
				preview: scope.docsOnly
					? { kind: 'none', reason: 'Documentation only' }
					: { kind: 'command', command: 'pnpm run dev' },
			},
		}
		console.log(JSON.stringify({ ...plan, guide }, null, 2))
	} else {
		runChecks(plan)
		if (stagedScope(cwd, plan.base).tree !== plan.tree)
			throw new Error('The staged tree changed during validation.')
		finishCheck?.(plan)
		console.log(
			JSON.stringify(
				{
					base: plan.base,
					tree: plan.tree,
					localCi: { status: 'pass', commands: [plan.command] },
					trailer: scopeLine(plan.base, plan.tree),
				},
				null,
				2,
			),
		)
	}
}
