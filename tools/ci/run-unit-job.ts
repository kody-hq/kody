/**
 * Run a Validate shard on Linux. The budget includes checkout and setup,
 * measured from the first step on this runner. Only a Workers timeout can
 * defer to a second runner. The final gate requires a pass for each shard.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { markUnitReport } from './unit-report.ts'
import { suiteEnvironment, suiteScripts } from './validation-suite.ts'
import { parseCiShard } from '../ci-shard.ts'
import { isExecutedDirectly } from '../node-runtime.ts'

const budgets = {
	node: { watch: 700, limit: 840 },
	workers: { watch: 620, limit: 780 },
}
type Suite = keyof typeof budgets
const now = () => Math.floor(Date.now() / 1000)

export function unitJobResult(input: {
	suite: Suite
	status: number | null
	signal?: NodeJS.Signals | null
	elapsed: number
	attemptSeconds: number
	timeoutSeconds: number
	retry: boolean
	event: string
}) {
	const { suite, elapsed, event } = input
	const { watch, limit } = budgets[suite]
	// GNU timeout can kill its own process group on --kill-after. Node
	// reports SIGKILL and no status where a shell would return 137.
	const status = input.status ?? (input.signal === 'SIGKILL' ? 137 : 1)
	// The process can also exit with these codes itself before the deadline.
	if (
		suite === 'workers' &&
		(status === 124 || status === 137) &&
		input.attemptSeconds >= input.timeoutSeconds
	) {
		return {
			outcome: 'timeout',
			exitCode: input.retry ? status : 0,
			message: input.retry
				? 'Timed out again on a fresh runner.'
				: 'Timed out. A fresh runner must pass this shard.',
		}
	}
	if (status !== 0) return { outcome: 'fail', exitCode: status, message: '' }
	const blocking = event === 'pull_request' || event === 'merge_group'
	if (elapsed > limit && blocking)
		return { outcome: 'fail', exitCode: 1, message: 'Exceeded the hard limit.' }
	return {
		outcome: 'pass',
		exitCode: 0,
		message:
			elapsed > limit
				? 'Exceeded the advisory limit.'
				: elapsed > watch
					? 'Crossed the watch threshold.'
					: '',
	}
}

if (isExecutedDirectly(import.meta.url)) {
	const suite = process.argv[2]
	const start = Number(process.env.UNIT_JOB_START_EPOCH)
	if ((suite !== 'node' && suite !== 'workers') || !Number.isSafeInteger(start))
		throw new Error(
			'Expected a unit suite (node or workers) and UNIT_JOB_START_EPOCH.',
		)
	const shard = parseCiShard(
		process.env[suite === 'workers' ? 'WORKERS_TEST_SHARD' : 'NODE_TEST_SHARD'],
	)
	if (!shard) throw new Error('Missing unit shard.')
	const { watch, limit } = budgets[suite]
	const timeoutSeconds = Math.max(60, start + limit - now())
	const attemptStart = performance.now()
	const result = spawnSync(
		suite === 'workers' ? 'timeout' : 'pnpm',
		suite === 'workers'
			? [
					'--signal=TERM',
					'--kill-after=60s',
					`${timeoutSeconds}s`,
					'pnpm',
					'run',
					suiteScripts.workers,
				]
			: ['run', suiteScripts.node],
		{
			stdio: 'inherit',
			env: suiteEnvironment(
				suite,
				`${shard.current}/${shard.total}`,
				process.env,
			),
		},
	)
	if (result.error) throw result.error
	const elapsed = now() - start
	const { outcome, exitCode, message } = unitJobResult({
		suite,
		status: result.status,
		signal: result.signal,
		elapsed,
		attemptSeconds: (performance.now() - attemptStart) / 1_000,
		timeoutSeconds,
		retry: process.env.WORKERS_ATTEMPT === '2',
		event: process.env.GITHUB_EVENT_NAME ?? '',
	})
	if (outcome === 'pass') markUnitReport(suite, shard.current)
	if (suite === 'workers' && process.env.GITHUB_OUTPUT)
		appendFileSync(
			process.env.GITHUB_OUTPUT,
			`outcome_${shard.current}=${outcome}\n`,
		)
	const line = `${suite} ${shard.current}/${shard.total} took ${elapsed}s (watch ${watch}s, limit ${limit}s)`
	console.log(line)
	if (message)
		console.log(`::${exitCode ? 'error' : 'warning'}::${line}. ${message}`)
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}. ${message}\n`)
	process.exitCode = exitCode
}
