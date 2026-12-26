/**
 * A shadow check on an approved, disposable Kody execution context. Package
 * Build Providers keep their own publish contract. There is no package upload
 * ticket, arbitrary command, deployment authority or cache writer here.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isExecutedDirectly } from '../node-runtime.ts'
import { agentEnvironment, preparationTask, trustedOrigin } from './prepare.ts'
import { repository } from './ship-readiness.ts'
import type { summarizeTests } from './test-evidence.ts'
import type { readTaskEvidence } from './task-evidence.ts'

type Snapshot = {
	head: string
	base: string
	tree: string
	workflow: string
	lock: string
	node: string
}
type Request = Snapshot & {
	suite: 'node' | 'e2e'
	shard: string
	deadline: number
	expectedIds: string
}
type Offer = {
	context: string
	slots: number
	image: string
	approved: boolean
	disposable: boolean
	queueMs: number
	setupMs: number
	runMs: number
	returnMs: number
	cents: number
}
type Plan = {
	request: Request
	offers: Array<Offer>
	githubMs: number
	maxCents: number
}

function signature({ head, base, tree, workflow, lock, node }: Snapshot) {
	return [repository, head, base, tree, workflow, lock, node]
}

export function checkKey(request: Request) {
	const { suite, shard, expectedIds, node, deadline } = request
	if (
		(suite !== 'node' && suite !== 'e2e') ||
		typeof shard !== 'string' ||
		!Number.isSafeInteger(deadline) ||
		!/^26\.\d+\.\d+$/.test(node) ||
		!/^[a-f0-9]{64}$/.test(expectedIds) ||
		!signature(request)
			.slice(1, 6)
			.every((s) => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s))
	)
		throw new Error('Invalid check request.')
	preparationTask(suite, shard, {})
	return createHash('sha256')
		.update(JSON.stringify([...signature(request), suite, shard, expectedIds]))
		.digest('hex')
}

export function pickContext(plan: Plan, now = Date.now()) {
	const { request, offers, githubMs, maxCents } = plan
	const key = checkKey(request)
	if (request.deadline - now < 1000 || request.deadline > now + 30 * 60_000)
		return { key, route: 'github' as const }
	const candidates = offers
		.flatMap((offer) => {
			const durations = [
				offer.queueMs,
				offer.setupMs,
				offer.runMs,
				offer.returnMs,
			]
			if (
				offer.approved !== true ||
				offer.disposable !== true ||
				!Number.isSafeInteger(offer.slots) ||
				offer.slots < 1 ||
				typeof offer.context !== 'string' ||
				!/^[a-zA-Z0-9_-]+$/.test(offer.context) ||
				offer.image !== 'ubuntu-24.04-x64' ||
				![...durations, offer.cents, maxCents, githubMs].every(
					(n) => Number.isSafeInteger(n) && n >= 0,
				) ||
				offer.cents > maxCents
			)
				return []
			const ms = durations.reduce((a, b) => a + b, 0)
			if (ms >= githubMs || now + ms >= request.deadline) return []
			return [{ context: offer.context, ms, cents: offer.cents }]
		})
		.sort((a, b) => a.ms - b.ms || a.cents - b.cents)
	const best = candidates[0]
	if (!best) return { key, route: 'github' as const }
	const args = [
		key,
		...signature(request).slice(1),
		request.suite,
		request.shard,
		request.expectedIds,
		String(request.deadline),
	]
	return {
		key,
		route: 'shadow' as const,
		...best,
		command: {
			capability: 'kody-ci-shadow',
			args,
			timeoutMs: request.deadline - now,
		},
	}
}

export function validateAssignment(
	key: string,
	request: Request,
	local: Snapshot,
	now = Date.now(),
) {
	if (
		key !== checkKey(request) ||
		request.deadline <= now ||
		request.deadline > now + 30 * 60_000 ||
		JSON.stringify(signature(request)) !== JSON.stringify(signature(local))
	)
		throw new Error('Stale or mismatched check request.')
}

type Evidence = Pick<
	Request,
	'head' | 'base' | 'tree' | 'suite' | 'shard' | 'node'
> & {
	outcome: string
	fresh: boolean
	tests?: ReturnType<typeof summarizeTests>
	tasks: ReturnType<typeof readTaskEvidence>
}

export function shadowResult(
	request: Request,
	evidence: Evidence,
	finishedAt = Date.now(),
) {
	const task = evidence.tasks?.[0]
	const tests = evidence.tests
	if (
		finishedAt > request.deadline ||
		evidence.outcome !== 'pass' ||
		evidence.fresh !== true ||
		!(['head', 'base', 'tree', 'suite', 'shard', 'node'] as const).every(
			(k) => evidence[k] === request[k],
		) ||
		!tests ||
		tests.ids !== request.expectedIds ||
		tests.failures !== 0 ||
		!(tests.count > tests.skipped) ||
		evidence.tasks.length !== 1 ||
		task?.taskId !== 'worker:test-' + request.suite ||
		task.cacheStatus !== 'cache-miss' ||
		task.status !== 0
	)
		throw new Error('Late, failed or mismatched shadow result.')
	return { key: checkKey(request), finishedAt, tasks: evidence.tasks, tests }
}

// Pair a fresh GitHub receipt with its Kody result. Use one independent
// change per sample and measure the remaining jobs too. Making a shard
// faster cannot move the gate past another unfinished check.
type Sample = {
	request: Request
	github: {
		tree: string
		target: string
		shard: string
		tests?: Evidence['tests']
		tasks: Evidence['tasks']
	}
	shadow?: ReturnType<typeof shadowResult>
	githubMs: number
	otherMs: number
	returnedMs: number
	verdictMs: number
	runnerMs: number
	replaceableMs: number
	cents: number
	peak: boolean
	cold: boolean
}

export function compareProvider({
	samples,
	maxCents,
}: {
	samples: Array<Sample>
	maxCents: number
}) {
	const seen = new Map<string, string>()
	const matched: Array<Sample> = []
	let missing = 0,
		disagreements = 0,
		cents = 0
	for (const sample of samples) {
		const { github, request, shadow } = sample
		const key = checkKey(request)
		const previous = seen.get(request.tree)
		if (previous) {
			if (previous !== JSON.stringify(sample)) disagreements++
			continue
		}
		seen.set(request.tree, JSON.stringify(sample))
		if (
			![
				sample.githubMs,
				sample.otherMs,
				sample.returnedMs,
				sample.verdictMs,
				sample.runnerMs,
				sample.replaceableMs,
				sample.cents,
				maxCents,
			].every((n) => Number.isSafeInteger(n) && n >= 0) ||
			sample.replaceableMs > sample.runnerMs ||
			sample.otherMs + sample.verdictMs > sample.githubMs ||
			sample.returnedMs === 0 ||
			typeof sample.peak !== 'boolean' ||
			typeof sample.cold !== 'boolean'
		)
			throw new Error('Invalid pilot measurement.')
		cents += sample.cents
		if (!shadow || !github.tests) {
			missing++
			continue
		}
		const actual = github.tasks[0]
		const other = shadow.tasks[0]
		if (
			shadow.key !== key ||
			!Number.isSafeInteger(shadow.finishedAt) ||
			shadow.finishedAt > request.deadline ||
			github.tree !== request.tree ||
			github.target !== 'test-' + request.suite ||
			github.shard !== request.shard ||
			github.tasks.length !== 1 ||
			shadow.tasks.length !== 1 ||
			!actual ||
			!other ||
			actual.taskId !== 'worker:' + github.target ||
			actual.taskId !== other.taskId ||
			actual.hash !== other.hash ||
			actual.status !== 0 ||
			other.status !== 0 ||
			actual.cacheStatus !== 'cache-miss' ||
			other.cacheStatus !== 'cache-miss' ||
			github.tests.ids !== request.expectedIds ||
			github.tests.failures !== 0 ||
			!(github.tests.count > github.tests.skipped) ||
			!(
				['ids', 'results', 'failures', 'count', 'retries', 'skipped'] as const
			).every((k) => github.tests?.[k] === shadow.tests?.[k])
		) {
			disagreements++
			continue
		}
		matched.push(sample)
	}
	const p90 = (values: Array<number>) =>
		values.sort((a, b) => a - b)[Math.ceil(values.length * 0.9) - 1] ?? null
	const baseline = p90(matched.map((s) => s.githubMs))
	const projected = p90(
		matched.map((s) => Math.max(s.otherMs, s.returnedMs) + s.verdictMs),
	)
	const peak = matched.filter((s) => s.peak)
	const demand = peak.reduce((sum, s) => sum + s.runnerMs, 0)
	const freed = peak.reduce((sum, s) => sum + s.replaceableMs, 0)
	const savings =
		baseline !== null && projected !== null ? baseline - projected : null
	const reduction = demand ? freed / demand : null
	const cold = matched.filter((s) => s.cold).length
	return {
		changes: matched.length,
		missing,
		disagreements,
		cold,
		peak: peak.length,
		cents,
		githubP90Ms: baseline,
		projectedP90Ms: projected,
		projectedPeakReduction: reduction,
		meetsPilotTargets:
			matched.length >= 30 &&
			cold > 0 &&
			demand > 0 &&
			cents <= maxCents &&
			missing === 0 &&
			disagreements === 0 &&
			savings !== null &&
			savings >= 0 &&
			(savings >= 120_000 || (reduction ?? 0) >= 0.25),
	}
}

// One machine owns one isolated checkout and browser port per slot. The
// operator stages the trusted head and origin/main outside this command.
function shadow(key: string, request: Request) {
	if (
		process.env.KODY_SANDBOX !== 'bubblewrap' ||
		process.cwd() !== '/srv/kody-ci'
	)
		throw new Error('Use the named command in its disposable Linux sandbox.')
	if (
		process.platform !== 'linux' ||
		process.arch !== 'x64' ||
		!/^ID=ubuntu$/m.test(readFileSync('/etc/os-release', 'utf8')) ||
		!/^VERSION_ID="24\.04"$/m.test(readFileSync('/etc/os-release', 'utf8'))
	)
		throw new Error('Requires Ubuntu 24.04 x64.')
	const env = agentEnvironment(process.env)
	const cwd = resolve(import.meta.dirname, '../..')
	const repo = execFileSync('git', ['remote', 'get-url', 'origin'], {
		cwd,
		encoding: 'utf8',
		env,
	}).trim()
	if (!trustedOrigin(repo)) throw new Error('Unexpected origin.')
	const local = JSON.parse(
		execFileSync(process.execPath, ['tools/ci/prepare.ts', '--plan'], {
			cwd,
			env,
			encoding: 'utf8',
			timeout: 30_000,
			stdio: 'pipe',
		}),
	) as Snapshot
	validateAssignment(key, request, local)
	const directory = '.tmp/check-provider'
	mkdirSync(directory, { recursive: true })
	// Browser output alone can exceed 50 MB. Save diagnostics locally and
	// read only the coordinator's receipt. Creating this file also claims
	// the key once, including when a failed host receives a duplicate.
	const log = openSync(join(directory, key + '.log'), 'wx', 0o600)
	const args = [
		'--fresh',
		'--report-key',
		key,
		'--head',
		local.head,
		'--base',
		local.base,
		'--tree',
		local.tree,
		'--suite',
		request.suite,
		'--shard',
		request.shard,
	]
	try {
		const seconds = Math.floor((request.deadline - Date.now()) / 1000)
		if (seconds < 1) throw new Error('Expired shadow check.')
		// GNU timeout also stops the pnpm and test processes in the group.
		execFileSync(
			'timeout',
			[
				'--kill-after=5s',
				seconds + 's',
				process.execPath,
				join(cwd, 'tools/ci/prepare.ts'),
				...args,
			],
			{
				env,
				stdio: ['ignore', log, log],
			},
		)
	} finally {
		closeSync(log)
	}
	const evidence = JSON.parse(
		readFileSync(join('.tmp/ci-preparation', key + '.json'), 'utf8'),
	) as Evidence
	return shadowResult(request, evidence)
}

if (isExecutedDirectly(import.meta.url)) {
	const [action, value, ...args] = process.argv.slice(2)
	try {
		if (!value) throw new Error('Missing input.')
		if (action === 'plan')
			console.log(
				JSON.stringify(pickContext(JSON.parse(readFileSync(value, 'utf8')))),
			)
		else if (action === 'compare') {
			const result = compareProvider(JSON.parse(readFileSync(value, 'utf8')))
			console.log(JSON.stringify(result, null, 2))
			if (result.disagreements) process.exitCode = 1
		} else if (action === 'run') {
			const [
				head,
				base,
				tree,
				workflow,
				lock,
				node,
				suite,
				shard,
				expectedIds,
				deadline,
			] = args
			if (
				!head ||
				!base ||
				!tree ||
				!workflow ||
				!lock ||
				!node ||
				(suite !== 'node' && suite !== 'e2e') ||
				!shard ||
				!expectedIds ||
				args.length !== 10
			)
				throw new Error('Missing input.')
			console.log(
				JSON.stringify(
					shadow(value, {
						head,
						base,
						tree,
						workflow,
						lock,
						node,
						suite,
						shard,
						expectedIds,
						deadline: Number(deadline),
					}),
				),
			)
		} else throw new Error('Unknown command.')
	} catch {
		console.error(
			'Shadow check did not complete. Keep the GitHub verdict and investigate the provider.',
		)
		process.exitCode = 1
	}
}
