import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readTests } from './test-evidence.ts'

type Task = {
	taskId: string
	target: string
	hash: string
	cacheStatus: 'remote-cache-hit' | 'local-cache-hit' | 'cache-miss'
	status: number
	startTime: string
	endTime: string
}

function validTask(task: Task) {
	return (
		typeof task.taskId === 'string' &&
		/^[@a-zA-Z0-9_/.-]+:[a-zA-Z0-9-]+$/.test(task.taskId) &&
		typeof task.hash === 'string' &&
		/^[1-9]\d{0,19}$/.test(task.hash) &&
		Number.isInteger(task.status) &&
		['remote-cache-hit', 'local-cache-hit', 'cache-miss'].includes(
			task.cacheStatus,
		) &&
		Number.isFinite(Date.parse(task.startTime)) &&
		Date.parse(task.endTime) >= Date.parse(task.startTime)
	)
}

// Nx writes one summary per cache directory. CI and the preparation runner
// each run one suite per checkout. Never take a parallel or earlier run's data.
export function readTaskEvidence(
	cache: string,
	started: number,
	target: string,
) {
	try {
		const report = JSON.parse(
			readFileSync(join(cache, 'run.json'), 'utf8'),
		) as { run: { startTime: string }; tasks: Array<Task> }
		if (
			!(Date.parse(report.run.startTime) >= started) ||
			!Array.isArray(report.tasks)
		)
			return []
		const tasks = report.tasks.filter((task) =>
			target === 'typecheck'
				? /^typecheck(?:-|$)/.test(task.target)
				: task.target === target,
		)
		if (
			!tasks.every(validTask) ||
			new Set(tasks.map((t) => t.taskId)).size !== tasks.length ||
			(target !== 'typecheck' &&
				(tasks.length !== 1 || tasks[0]?.taskId !== `worker:${target}`))
		)
			return []
		return tasks.map(
			({ taskId, hash, cacheStatus, startTime, endTime, status }) => ({
				taskId,
				hash,
				cacheStatus,
				startTime,
				endTime,
				status,
			}),
		)
	} catch {
		return []
	}
}

export function recordCiCache(
	args: ReadonlyArray<string>,
	started: number,
	env: NodeJS.ProcessEnv,
) {
	if (env.GITHUB_ACTIONS !== 'true' || !env.GITHUB_STEP_SUMMARY) return
	const target =
		args[0] === 'run' &&
		/^worker:test-(node|workers|e2e|mcp)$/.test(args[1] ?? '')
			? args[1]!.slice('worker:'.length)
			: args.join(' ') === 'run-many -t typecheck'
				? 'typecheck'
				: null
	if (!target) return
	const tasks = readTaskEvidence(
		env.NX_CACHE_DIRECTORY || '.nx/cache',
		started,
		target,
	)
	if (!tasks.length) return
	const hits = tasks.filter(
		(task) => task.cacheStatus === 'remote-cache-hit',
	).length
	// Keep this machine readable for the pilot. Don't publish terminal output or
	// environment variables, either can include credentials from a failed job.
	try {
		const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
			encoding: 'utf8',
		}).trim()
		const pull = /^refs\/pull\/(\d+)\/merge$/.exec(env.GITHUB_REF ?? '')
		console.log(
			'KODY_CI_CACHE ' +
				JSON.stringify({
					run: env.GITHUB_RUN_ID,
					attempt: env.GITHUB_RUN_ATTEMPT,
					pr:
						env.GITHUB_EVENT_NAME === 'pull_request' && pull
							? Number(pull[1])
							: undefined,
					tree,
					target,
					tasks,
					tests: readTests(process.cwd(), target),
					shard: env.NODE_TEST_SHARD || env.WORKERS_TEST_SHARD || env.E2E_SHARD,
				}),
		)
		appendFileSync(
			env.GITHUB_STEP_SUMMARY,
			`Restored ${hits} of ${tasks.length} ${target} tasks from the shared cache.\n`,
		)
	} catch {
		console.warn('Could not append the cache summary.')
	}
}
