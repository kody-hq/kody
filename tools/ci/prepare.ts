import { execFileSync, spawn } from 'node:child_process'
import {
	copyFileSync,
	mkdirSync,
	mkdtempDisposableSync,
	readFileSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { isExecutedDirectly, resolvePnpmCommand } from '../node-runtime.ts'
import { readTests } from './test-evidence.ts'
import { readTaskEvidence } from './task-evidence.ts'
import {
	shardCounts,
	suiteEnvironment,
	suiteScripts,
	type ValidationSuite,
} from './validation-suite.ts'

export function agentEnvironment(source: NodeJS.ProcessEnv) {
	const env: NodeJS.ProcessEnv = {
		// Nx 23 can otherwise put run.json and artifacts in a per-user cache
		// shared between checkouts. Only this run may supply upload evidence.
		NX_CACHE_DIRECTORY: '.nx/cache',
		NX_WORKSPACE_DATA_DIRECTORY: '.nx/workspace-data',
		CI: '1',
		HUSKY: '0',
		NX_DAEMON: 'false',
		NX_INTERACTIVE: 'false',
		NX_TUI: 'false',
		NX_NO_CLOUD: 'true',
		NX_ISOLATE_PLUGINS: 'false',
		WRANGLER_SEND_METRICS: 'false',
	}
	for (const key of [
		'PATH',
		'HOME',
		'TMPDIR',
		'TMP',
		'TEMP',
		'LANG',
		'LC_ALL',
		'SystemRoot',
		'USER',
		'SHELL',
	]) {
		if (source[key]) env[key] = source[key]
	}
	return env
}

function git(cwd: string, ...args: Array<string>) {
	return execFileSync(
		'git',
		['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args],
		{
			cwd,
			encoding: 'utf8',
			env: agentEnvironment(process.env),
			stdio: ['ignore', 'pipe', 'pipe'],
		},
	).trim()
}

export function currentInputs(repo: string) {
	if (git(repo, 'status', '--porcelain', '--untracked-files=normal'))
		throw new Error(
			'Preparation needs a clean, committed change. Use pnpm run validate while editing.',
		)
	return {
		head: git(repo, 'rev-parse', 'HEAD'),
		base: git(repo, 'rev-parse', 'refs/remotes/origin/main^{commit}'),
	}
}

export function assertCurrent(
	repo: string,
	expected: { head: string; base: string },
) {
	const { head, base } = currentInputs(repo)
	if (head !== expected.head || base !== expected.base)
		throw new Error(
			'The head or base moved during preparation. Recheck this combination.',
		)
}

export function checkoutMerge(
	repo: string,
	cwd: string,
	inputs: { head: string; base: string },
) {
	// Only the disposable clone gets a merge commit. The source index, refs,
	// local .env files and installed dependencies never enter the checkout.
	git(repo, 'clone', '--quiet', '--no-checkout', '--shared', '--', repo, cwd)
	const { base, head } = inputs
	const tree = git(cwd, 'merge-tree', '--write-tree', base, head)
	if (!/^[0-9a-f]{40}$/.test(tree))
		throw new Error('Could not project a clean merge.')
	const merge = git(
		cwd,
		'-c',
		'user.name=Kody validation',
		'-c',
		'user.email=validation@localhost',
		'commit-tree',
		tree,
		'-p',
		base,
		...(base === head ? [] : ['-p', head]),
		'-m',
		'Local validation of the proposed tree',
	)
	git(cwd, 'checkout', '--quiet', '--detach', merge)
	return { ...inputs, tree }
}

export function preparationTask(
	suite: string,
	shard: string | undefined,
	source: NodeJS.ProcessEnv,
) {
	if (suite === 'typecheck' && !shard)
		return { script: 'typecheck', target: 'typecheck', env: source }
	if ((suite !== 'node' && suite !== 'workers' && suite !== 'e2e') || !shard)
		throw new Error(
			'Choose typecheck or a single shard, for example --suite e2e --shard 1/4.',
		)
	return {
		script: suiteScripts[suite],
		target: 'test-' + suite,
		env: suiteEnvironment(suite, shard, source),
	}
}

function run(
	cwd: string,
	env: NodeJS.ProcessEnv,
	command: string,
	args: Array<string>,
) {
	return new Promise<void>((resolve, reject) => {
		const child = spawn(command, args, {
			cwd,
			env,
			stdio: 'inherit',
			shell: process.platform === 'win32' && command === resolvePnpmCommand(),
		})
		child.once('error', reject)
		child.once('close', (status, signal) =>
			status === 0
				? resolve()
				: reject(
						new Error(
							`${command} ${args.join(' ')} failed (${signal ?? status}).`,
						),
					),
		)
	})
}

export function trustedOrigin(url: string) {
	if (
		/^https:\/\/git-manager\.devin\.ai\/proxy\/github\.com\/kody-hq\/kody(?:\.git)?$/.test(
			url,
		)
	)
		return true
	return /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)(?:kody-hq|kentcdodds)\/kody(?:\.git)?$/i.test(
		url,
	)
}

async function main() {
	const { values } = parseArgs({
		options: {
			suite: { type: 'string', default: 'typecheck' },
			shard: { type: 'string' },
			tree: { type: 'string' },
			head: { type: 'string' },
			base: { type: 'string' },
			plan: { type: 'boolean' },
			publish: { type: 'boolean' },
			fresh: { type: 'boolean' },
			'report-key': { type: 'string' },
		},
	})
	const { suite, shard } = values
	const reportKey = values['report-key']
	if (
		reportKey !== undefined &&
		(!values.fresh || !/^[a-f0-9]{64}$/.test(reportKey))
	)
		throw new Error('Use a valid report key for a fresh provider check.')
	// The named command starts in an empty disposable slot. Its trusted
	// checkout is mounted read-only, outside the writable sandbox paths.
	const slot = process.cwd()
	const repo = reportKey ? resolve(import.meta.dirname, '../..') : slot
	const started = Date.now()
	const inputs = currentInputs(repo)
	if (
		(values.head && values.head !== inputs.head) ||
		(values.base && values.base !== inputs.base)
	)
		throw new Error('The requested head or base changed.')
	if (
		values.publish &&
		(values.fresh ||
			values.plan ||
			!trustedOrigin(git(repo, 'remote', 'get-url', 'origin')) ||
			process.env.GITHUB_ACTIONS === 'true')
	)
		throw new Error(
			'Use --publish only for trusted local or provider work on Kody.',
		)
	using temp = mkdtempDisposableSync(join(tmpdir(), 'kody-prepare-'))
	const cwd = join(temp.path, 'source')
	const merge = checkoutMerge(repo, cwd, inputs)
	if (values.tree && values.tree !== merge.tree)
		throw new Error('The projected tree changed. Request a new plan.')
	const node = readFileSync(join(cwd, '.nvmrc'), 'utf8').trim()
	if (values.plan) {
		console.log(
			JSON.stringify(
				{
					...merge,
					workflow: git(cwd, 'rev-parse', 'HEAD:.github'),
					lock: git(cwd, 'rev-parse', 'HEAD:pnpm-lock.yaml'),
					node,
					tasks: [
						{ suite: 'typecheck' },
						...(Object.keys(shardCounts) as Array<ValidationSuite>).flatMap(
							(name) =>
								Array.from({ length: shardCounts[name] }, (_, i) => ({
									suite: name,
									shard: `${i + 1}/${shardCounts[name]}`,
								})),
						),
					],
				},
				null,
				2,
			),
		)
		return
	}
	if (process.versions.node !== node)
		throw new Error(
			`Use Node ${node} to match Validate. Run nvm install and nvm use.`,
		)
	const task = preparationTask(suite, shard, {
		...agentEnvironment(process.env),
		...(reportKey && {
			HOME: temp.path,
			PLAYWRIGHT_BROWSERS_PATH: resolve(repo, '../kody-browsers'),
		}),
		MIGRATION_VALIDATION_BASE: merge.base,
	})
	const name = [merge.tree, suite, shard?.replace('/', '-'), started]
		.filter(Boolean)
		.join('-')
	const reports = join(slot, '.tmp', 'ci-preparation')
	mkdirSync(reports, { recursive: true })
	const path = join(reports, (reportKey ?? name) + '.json')
	const info = {
		...merge,
		fresh: !!values.fresh,
		suite,
		shard,
		startedAt: new Date(started).toISOString(),
		node,
		os: process.platform,
		arch: process.arch,
	}
	const save = (data: object) =>
		writeFileSync(
			path,
			JSON.stringify(
				{ ...info, ...data, endedAt: new Date().toISOString() },
				null,
				2,
			) + '\n',
		)
	let taskStarted: number | undefined
	const results = () => ({
		tasks:
			taskStarted === undefined
				? []
				: readTaskEvidence(join(cwd, '.nx/cache'), taskStarted, task.target),
		tests: taskStarted === undefined ? undefined : readTests(cwd, task.target),
	})
	console.log(
		`Preparing ${suite} ${shard ?? ''} for ${merge.tree}. Report at ${path}`,
	)
	try {
		await run(cwd, task.env, process.execPath, [
			'tools/ci/pnpm-install-with-retry.ts',
			...(reportKey
				? ['--offline', '--store-dir', join(slot, 'pnpm-store')]
				: ['--prefer-offline']),
		])
		copyFileSync(
			join(cwd, 'packages/worker/.env.example'),
			join(cwd, 'packages/worker/.env'),
		)
		// A read-only provider image needs no workspace dependencies in the
		// coordinator. Install them only in the disposable projected tree.
		const exchange = values.publish
			? (await import('./kody-cache-grants.ts')).kodyGrantExchange({
					...agentEnvironment(process.env),
					KODY_API_TOKEN: process.env.KODY_API_TOKEN,
				})
			: undefined
		const cache = values.fresh
			? undefined
			: await (await import('./agent-cache.ts')).startAgentCache(exchange)
		try {
			const env = cache
				? { ...task.env, ...cache.env }
				: { ...task.env, NX_SKIP_NX_CACHE: 'true' }
			const pnpm = resolvePnpmCommand()
			mkdirSync(join(cwd, '.nx/cache'), { recursive: true })
			taskStarted = Date.now()
			if (suite === 'e2e')
				await run(cwd, env, 'bash', [
					'tools/ci/run-browser-tests.sh',
					pnpm,
					'run',
					task.script,
				])
			else await run(cwd, env, pnpm, ['run', task.script])
			assertCurrent(repo, merge)
			if (
				git(cwd, 'status', '--porcelain') ||
				git(cwd, 'rev-parse', 'HEAD^{tree}') !== merge.tree
			)
				throw new Error('The prepared checkout changed while running checks.')
			const { tasks, tests } = results()
			if (!tasks.length || tasks.some((t) => t.status !== 0))
				throw new Error('Missing or failed Nx evidence. No results shared.')
			if (suite !== 'typecheck' && (!tests || tests.failures))
				throw new Error('Missing or failed test evidence. No results shared.')
			const uploads = await cache?.publish(tasks, tests)
			if (cache && tests?.retries)
				console.warn('Tests needed a retry. No results shared.')
			const hits = tasks.filter(
				(t) => t.cacheStatus === 'remote-cache-hit',
			).length
			const written = Object.values(uploads ?? {}).filter(
				(o) => o.result === 'uploaded',
			).length
			save({ outcome: 'pass', tasks, uploads, tests })
			console.log(
				'KODY_PREPARED ' +
					JSON.stringify({
						...info,
						tasks,
						tests,
						uploads,
						endedAt: new Date().toISOString(),
					}),
			)
			console.log(
				`Passed ${tasks.length} tasks. Restored ${hits} from the shared cache and uploaded ${written}. GitHub still verifies the release.`,
			)
		} finally {
			await cache?.close()
		}
	} catch (error) {
		save({ outcome: 'failed', ...results() })
		throw error
	}
}
if (isExecutedDirectly(import.meta.url)) await main()
