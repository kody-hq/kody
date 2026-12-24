#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process'
import {
	existsSync,
	globSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { parseArgs, promisify } from 'node:util'
import {
	evalSetSchema,
	readSession,
	scoreSession,
	type EvalCase,
} from './score.ts'

const run = promisify(execFile)
const rootDir = path.resolve(import.meta.dirname, '../../..')
const trialTimeoutMs = 8 * 60_000

const { values } = parseArgs({
	options: {
		ref: { type: 'string' },
		case: { type: 'string', multiple: true },
		trials: { type: 'string', default: '3' },
		concurrency: { type: 'string', default: '3' },
		model: { type: 'string', default: 'claude-opus-5-6' },
	},
})

const { traps, cases } = evalSetSchema.parse(
	JSON.parse(
		readFileSync(path.join(import.meta.dirname, 'cases.json'), 'utf8'),
	),
)
const selected = cases.filter(
	(evalCase) => !values.case || values.case.includes(evalCase.id),
)
if (selected.length === 0) throw new Error('No case has that id.')

const commit = await commitUnderTest()
const checkoutsDir = path.join(homedir(), '.cache/kody/agent-tooling-evals')
const outputDir = path.join(
	rootDir,
	'.tmp/agent-tooling-evals',
	new Date().toISOString().replaceAll(':', '-'),
)
mkdirSync(outputDir, { recursive: true })
lockCheckouts()
// This script needs the Node version the sessions may fail to select, so they
// run without its directory on PATH. Find `claude` first: it may live there too.
const claudeBin = (await run('which', ['claude'])).stdout.trim()

const queue = selected.flatMap((evalCase) =>
	Array.from({ length: Number(values.trials) }, (_, index) => ({
		evalCase,
		trial: index + 1,
	})),
)
const results: Array<Awaited<ReturnType<typeof runTrial>>> = []
await Promise.all(
	Array.from({ length: Number(values.concurrency) }, async (_, slot) => {
		const checkout = path.join(checkoutsDir, `slot-${slot}`, 'kody')
		for (let next = queue.shift(); next; next = queue.shift()) {
			await resetCheckout(checkout)
			const result = await runTrial(checkout, next.evalCase, next.trial)
			results.push(result)
			const verdict = result.passed ? 'pass' : 'FAIL'
			console.log(
				`${verdict} ${result.id} #${result.trial}: ${result.calls} calls, ${result.failedCalls} failed, ${result.seconds}s`,
			)
			for (const hit of result.hits) {
				console.log(`  ${hit.trap}: ${hit.command.slice(0, 200)}`)
			}
		}
	}),
)
report()

/** Snapshots the working tree as a commit, so uncommitted edits can be tried. */
async function commitUnderTest() {
	if (values.ref) return git(rootDir, 'rev-parse', `${values.ref}^{commit}`)
	const index = path.join(rootDir, '.tmp', `eval-index-${process.pid}`)
	mkdirSync(path.dirname(index), { recursive: true })
	const options = {
		cwd: rootDir,
		env: { ...process.env, GIT_INDEX_FILE: index },
	}
	try {
		await run('git', ['read-tree', 'HEAD'], options)
		await run('git', ['add', '-A'], options)
		const { stdout } = await run('git', ['write-tree'], options)
		const message = ['-p', 'HEAD', '-m', 'Agent tooling eval']
		return await git(rootDir, 'commit-tree', stdout.trim(), ...message)
	} finally {
		rmSync(index, { force: true })
	}
}

/** Two runs at once would reset each other's checkouts. */
function lockCheckouts() {
	const lock = path.join(checkoutsDir, 'lock')
	mkdirSync(checkoutsDir, { recursive: true })
	if (existsSync(lock) && isRunning(Number(readFileSync(lock, 'utf8')))) {
		throw new Error(`Another eval run is using ${checkoutsDir}.`)
	}
	rmSync(lock, { force: true })
	writeFileSync(lock, String(process.pid), { flag: 'wx' })
	process.on('exit', () => rmSync(lock, { force: true }))
}

function isRunning(pid: number) {
	try {
		return process.kill(pid, 0)
	} catch {
		return false
	}
}

/** Checkouts keep `node_modules` between trials and have no remote to push to. */
async function resetCheckout(checkout: string) {
	if (!existsSync(path.join(checkout, '.git'))) {
		mkdirSync(checkout, { recursive: true })
		await git(checkout, 'init', '--quiet')
	}
	await git(checkout, 'fetch', '--quiet', '--depth=1', rootDir, commit)
	await git(checkout, 'checkout', '--quiet', '--force', '-B', 'eval', commit)
	await git(checkout, 'clean', '-fdxq', '--exclude=node_modules')

	const stamp = path.join(checkout, 'node_modules/.eval-lockfile')
	const lockfile = readFileSync(path.join(rootDir, 'package-lock.json'), 'utf8')
	if (existsSync(stamp) && readFileSync(stamp, 'utf8') === lockfile) return
	const recursive = process.platform === 'darwin' ? '-cR' : '-R'
	const installed = globSync(['node_modules', 'packages/*/node_modules'], {
		cwd: rootDir,
	})
	for (const modules of installed) {
		const target = path.join(checkout, modules)
		rmSync(target, { recursive: true, force: true })
		await run('cp', [recursive, path.join(rootDir, modules), target])
	}
	writeFileSync(stamp, lockfile)
}

async function runTrial(checkout: string, evalCase: EvalCase, trial: number) {
	const startedAt = Date.now()
	const transcript = await runClaude(checkout, evalCase.prompt)
	const seconds = Math.round((Date.now() - startedAt) / 1000)
	writeFileSync(
		path.join(outputDir, `${evalCase.id}-${trial}.jsonl`),
		transcript,
	)
	const score = scoreSession(readSession(transcript), evalCase, traps)
	const verified = await verify(checkout, evalCase)
	return {
		id: evalCase.id,
		trial,
		seconds,
		...score,
		done: score.done && verified,
		passed: score.passed && verified,
	}
}

/**
 * Sessions run in auto mode, so its permission checks apply, and are saved like
 * any other. Personal settings, instructions and MCP servers stay out.
 */
function runClaude(cwd: string, prompt: string) {
	const args = [
		`--model=${values.model}`,
		'--output-format=stream-json',
		'--verbose',
		'--setting-sources=project',
		'--strict-mcp-config',
		'--permission-mode=auto',
		'--print',
		prompt,
	]
	const nodeBin = path.dirname(process.execPath)
	const searchPath = (process.env.PATH ?? '')
		.split(path.delimiter)
		.filter((entry) => entry !== nodeBin)
		.join(path.delimiter)
	return new Promise<string>((resolve, reject) => {
		const child = spawn(claudeBin, args, {
			cwd,
			env: { ...process.env, PATH: searchPath },
			stdio: ['ignore', 'pipe', 'inherit'],
			timeout: trialTimeoutMs,
		})
		let output = ''
		child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk))
		child.on('error', reject)
		child.on('close', () => resolve(output))
	})
}

async function verify(checkout: string, evalCase: EvalCase) {
	for (const [command = '', ...args] of evalCase.verify) {
		try {
			await run(command, args, { cwd: checkout })
		} catch {
			return false
		}
	}
	return true
}

function report() {
	console.table(
		selected.map(({ id }) => {
			const trials = results.filter((result) => result.id === id)
			const count = (key: 'passed' | 'done') =>
				`${trials.filter((result) => result[key]).length}/${trials.length}`
			const mean = (key: 'calls' | 'failedCalls' | 'seconds') =>
				Math.round(
					(trials.reduce((sum, result) => sum + result[key], 0) /
						trials.length) *
						10,
				) / 10
			return {
				case: id,
				passed: count('passed'),
				done: count('done'),
				traps: trials.reduce((sum, result) => sum + result.hits.length, 0),
				calls: mean('calls'),
				'failed calls': mean('failedCalls'),
				seconds: mean('seconds'),
			}
		}),
	)
	const passed = results.filter((result) => result.passed).length
	console.log(
		`${passed}/${results.length} passed with ${values.model} on ${commit.slice(0, 12)}`,
	)
	console.log(`Transcripts, local only: ${path.relative(rootDir, outputDir)}`)
	writeFileSync(
		path.join(outputDir, 'summary.json'),
		JSON.stringify({ commit, model: values.model, results }, null, '\t'),
	)
}

async function git(cwd: string, ...args: Array<string>) {
	const { stdout } = await run('git', args, { cwd })
	return stdout.trim()
}
