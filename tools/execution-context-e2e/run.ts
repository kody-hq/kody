/**
 * End-to-end execution context check against a PR preview (never production):
 * register a throwaway context, run the daemon, execute on it with a host
 * folder and a host command, run a workflow step on it, stop the daemon,
 * assert no workerd is left, then revoke and delete.
 * See docs/contributing/execution-context-e2e.md.
 */
import { execFileSync, fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
	appendFileSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { openRehearsalSession } from '../preview-rehearsal/kody-session.ts'
import {
	callCapability,
	mintCliToken,
	readStringAt,
} from '../preview-rehearsal/cli-token.ts'
import { usernameFromEmail } from '../../packages/worker/src/identity/username.ts'
import {
	benchmarkClient,
	compare,
	runBenchmark,
} from '../ec-hop-bench/bench.ts'
import {
	benchmarkPackageExport,
	benchmarkPackageModule,
} from '../ec-hop-bench/fixtures.ts'
import {
	executionContextE2eEmail,
	executionContextE2eName,
	executionContextE2ePackageName,
	isStaleExecutionContextE2ePackage,
} from './accounts.ts'
import {
	capabilityReportErrorText,
	shouldRetryExecutionContextCapabilityReport,
	shouldRetryExecutionContextCli,
} from './retry.ts'

const appOrigin = (process.env.PREVIEW_ORIGIN ?? '').replace(/\/+$/, '')
const { protocol, hostname: host } = new URL(appOrigin || 'https://invalid')
if (
	protocol !== 'https:' ||
	!/^kody-[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(host)
)
	throw new Error(
		`PREVIEW_ORIGIN must be an https kody preview on workers.dev (got ${JSON.stringify(appOrigin)}). Production is never allowed.`,
	)
const apiOrigin = appOrigin.replace(/^(https:\/\/[^.]+)\./, '$1-api.')
const root = join(import.meta.dirname, '..', '..')
const cliEntry = join(root, 'packages', 'cli', 'dist', 'bin.js')
// One seed account per runner, so parallel jobs never share a plan limit.
function requiredRunner() {
	const value = process.env.EC_E2E_RUNNER
	if (!value)
		throw new Error(
			'Set EC_E2E_RUNNER to the matrix runner whose seed account this run uses (for example EC_E2E_RUNNER=ubuntu-latest).',
		)
	return value
}
const runner = requiredRunner()
const email = executionContextE2eEmail(runner)
const username = usernameFromEmail(email)
const runId = process.env.GITHUB_RUN_ID ?? String(Date.now())
const name = executionContextE2eName({
	runner,
	runId,
	runAttempt: process.env.GITHUB_RUN_ATTEMPT ?? '1',
	startedAt: Date.now(),
})
const workflowPackageName = executionContextE2ePackageName({ username, name })

const home = mkdtempSync(join(tmpdir(), 'kody-ec-e2e-home-'))
const folder = mkdtempSync(join(tmpdir(), 'kody-ec-e2e-folder-'))
const log = (line: string) => process.stdout.write(`[ec-e2e] ${line}\n`)

function cliEnv(token: string) {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		HOME: home,
		USERPROFILE: home,
		APPDATA: join(home, 'AppData', 'Roaming'),
		XDG_CONFIG_HOME: join(home, '.config'),
		XDG_STATE_HOME: join(home, '.local', 'state'),
		KODY_API_URL: apiOrigin,
		KODY_API_TOKEN: token,
		KODY_CONTEXT_KEY_PASSPHRASE: `e2e-${crypto.randomUUID()}`,
		// Previews sign key sets with the public test root (test only).
		KODY_ECP_TRUST_TEST_ROOT: '1',
		KODY_SKIP_SKILL_REFRESH: '1',
		KODY_SKIP_GIT_HELPER_REFRESH: '1',
	}
	return env
}

const cliRetryDelayMs = 2_000

function runCli(env: NodeJS.ProcessEnv, args: Array<string>) {
	return execFileSync(process.execPath, [cliEntry, ...args], {
		env,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'inherit'],
		windowsHide: true,
		timeout: 180_000,
	})
}

async function cli(env: NodeJS.ProcessEnv, args: Array<string>) {
	try {
		return runCli(env, args)
	} catch (error) {
		if (!shouldRetryExecutionContextCli(error, args)) throw error
		log(`retrying ${args.join(' ')} after a transient API failure`)
		await delay(cliRetryDelayMs)
		return runCli(env, args)
	}
}

type CapabilityReport = {
	contexts: Array<{ id: string; error?: string }>
}

async function reportCapability(env: NodeJS.ProcessEnv, args: Array<string>) {
	const parse = async () => JSON.parse(await cli(env, args)) as CapabilityReport
	let result = await parse()
	if (shouldRetryExecutionContextCapabilityReport(result.contexts, args)) {
		log(
			`retrying ${args.join(' ')} after a transient capability report failure`,
		)
		await delay(cliRetryDelayMs)
		result = await parse()
	}
	return result
}

function throwIfCapabilityRejected(result: CapabilityReport, message: string) {
	const errors = capabilityReportErrorText(result.contexts)
	if (errors) throw new Error(`${message} ${errors}`)
}

function workerdProcesses() {
	if (process.platform === 'win32') {
		const out = execFileSync(
			'tasklist.exe',
			['/FI', 'IMAGENAME eq workerd.exe', '/FO', 'CSV', '/NH'],
			{ encoding: 'utf8', windowsHide: true },
		)
		return out.split(/\r?\n/).filter((line) => /workerd\.exe/i.test(line))
	}
	try {
		return execFileSync('pgrep', ['-fl', 'workerd'], { encoding: 'utf8' })
			.split('\n')
			.filter((line) => line.trim() && !line.includes('pgrep'))
	} catch {
		return []
	}
}

const shellMarker = 'kody-ec-e2e-shell'
// Windows runs PowerShell by default; macOS and Linux run $SHELL.
const shellCommand =
	process.platform === 'win32'
		? `"${shellMarker}|$($PSVersionTable.PSEdition)|$((Get-Location).Path)"`
		: `printf '%s|%s' ${shellMarker} "$(pwd)"`

function findShellResult(
	value: unknown,
): { exitCode?: number; stdout?: string } | null {
	if (!value || typeof value !== 'object') return null
	const record = value as Record<string, unknown>
	if (record.shell && typeof record.shell === 'object')
		return record.shell as { exitCode?: number; stdout?: string }
	for (const child of Object.values(record)) {
		const hit = findShellResult(child)
		if (hit) return hit
	}
	return null
}

type RehearsalSession = Awaited<ReturnType<typeof openRehearsalSession>>

// `workflows.create` with `execution` (ADR 0086): the step runs a package
// export on the context, so it reads the host folder.
async function runWorkflowStepOnContext(session: RehearsalSession) {
	writeFileSync(join(folder, 'workflow.txt'), 'read by the workflow step')
	const packageJson = {
		name: workflowPackageName,
		version: '1.0.0',
		description: 'Execution context e2e workflow step',
		exports: {
			'./on-context': './src/on-context.ts',
			[`./${benchmarkPackageExport}`]: './src/ec-hop-bench.ts',
		},
		kody: { description: 'Execution context e2e workflow step' },
	}
	const saved = await callCapability(session, 'packageSave', {
		files: [
			{
				path: 'package.json',
				content: `${JSON.stringify(packageJson, null, 2)}\n`,
			},
			{
				path: 'README.md',
				content:
					'# Execution context e2e workflow step\n\nReads a host folder file from a workflow step on an execution context. Created and deleted by the e2e.\n',
			},
			{
				path: 'AGENTS.md',
				content:
					'# Agents\n\nThrowaway package for `tools/execution-context-e2e/run.ts`. `./on-context` takes `{ folder }` and returns `{ read }`.\n',
			},
			{
				path: 'src/ec-hop-bench.ts',
				content: benchmarkPackageModule,
			},
			{
				path: 'src/on-context.ts',
				content: `import { readFile } from 'node:fs/promises'
export default async function onContext(params) {
	const sep = params.folder.includes('\\\\') ? '\\\\' : '/'
	return { read: await readFile(params.folder + sep + 'workflow.txt', 'utf8') }
}
`,
			},
		],
	})
	const packageId = readStringAt(saved, ['package_id'], 'packageSave')
	const created = await session.execute(
		`import { workflows } from 'kody:runtime'
export default async function main(params) {
	return await workflows.create(params)
}
`,
		{
			exportName: './on-context',
			packageId,
			params: { folder },
			execution: { context: name },
		},
	)
	const workflowId = readStringAt(created, ['id'], 'workflows.create')
	log(`workflow ${workflowId} created on ${name}`)
	const deadline = Date.now() + 180_000
	for (;;) {
		const listed = (await session.api('runList', {
			workflow_id: workflowId,
			error_triage: 'all',
		})) as {
			runs?: Array<{
				status?: string
				error_message?: string | null
				metadata?: { result?: unknown }
			}>
		}
		const run = listed?.runs?.[0]
		if (run?.status === 'success') {
			if (
				!JSON.stringify(run.metadata?.result).includes('read by the workflow')
			)
				throw new Error(
					`The workflow step did not read the host folder: ${JSON.stringify(run.metadata?.result)}`,
				)
			break
		}
		// A failed attempt can still be retried, so only a terminal workflow
		// status ends the wait.
		if (run?.status === 'error') {
			const workflow = (await session.api('workflowRunList', {
				workflow_id: workflowId,
			})) as { workflows?: Array<{ status?: string | null }> }
			const status = workflow?.workflows?.[0]?.status
			if (status === 'errored' || status === 'terminated')
				throw new Error(`The workflow step failed: ${run.error_message}`)
		}
		if (Date.now() > deadline)
			throw new Error(
				`The workflow step never finished: ${JSON.stringify(listed)}`,
			)
		await delay(3000)
	}
	log(`workflow step ran on ${name}`)
}

/**
 * Deletes this account's throwaway e2e packages, including ones a failed or
 * cancelled earlier attempt left behind, so reruns start clean.
 */
async function deleteE2ePackages(session: RehearsalSession) {
	const listed = (await callCapability(session, 'packageList', {}).catch(
		(error: Error) => {
			log(
				`package list failed: ${error.message}. Earlier attempts' packages may stay on the preview.`,
			)
			return null
		},
	)) as { packages?: Array<{ package_id?: string; name?: string }> } | null
	for (const entry of listed?.packages ?? []) {
		if (!entry.package_id || !entry.name) continue
		if (
			!isStaleExecutionContextE2ePackage({
				packageName: entry.name,
				username,
				runner,
				runId,
				now: Date.now(),
			})
		)
			continue
		await callCapability(session, 'packageDelete', {
			package_id: entry.package_id,
			confirm_name: entry.name,
		})
			.then(() => log(`deleted package ${entry.name}`))
			.catch((error: Error) =>
				log(
					`package delete failed for ${entry.name}: ${error.message}. It stays on the preview until a later run finds it stale.`,
				),
			)
	}
}

/**
 * The online daemon config sets the running daemon's concurrency: Kody pushes
 * `grant.update`, the daemon reports the new limit, and the process that was
 * already running keeps running (no restart, no reconnect).
 */
async function changeMaxConcurrentLive(
	session: RehearsalSession,
	ecid: string,
	pid: number | undefined,
) {
	const reported = async () => {
		const got = (await session.api('executionContextGet', { id: ecid })) as {
			context?: {
				status?: string
				capabilities?: { maxConcurrent?: number }
			}
		}
		return got?.context?.capabilities?.maxConcurrent
	}
	const before = await reported()
	const after = before === 3 ? 4 : 3
	await session.api('executionContextDaemonConfig', {
		id: ecid,
		max_concurrent: after,
	})
	const deadline = Date.now() + 60_000
	while ((await reported()) !== after) {
		if (Date.now() > deadline)
			throw new Error(
				`The running daemon never reported max_concurrent ${after} (still ${String(await reported())}).`,
			)
		await delay(1000)
	}
	if (pid === undefined || !isRunning(pid))
		throw new Error('The daemon process exited during the config change.')
	log(
		`max_concurrent ${String(before)} -> ${after} applied live via executionContextDaemonConfig; daemon pid ${pid} kept running (no restart)`,
	)
}

function isRunning(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

async function main() {
	// The context lives in the account's personal org.
	const session = await openRehearsalSession(
		appOrigin,
		{ email, username, password: 'ilikecode' },
		{ orgSlug: username },
	)
	await deleteE2ePackages(session)
	let ecid: string | null = null
	// Its own process: `cli` blocks this one while a run is in flight.
	const lanServer = spawn(
		process.execPath,
		[
			'-e',
			`const server = require('node:http').createServer((_request, response) => response.end('lan:from-the-machine'))
server.listen(0, '127.0.0.1', () => console.log(server.address().port))`,
		],
		{ stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true },
	)
	try {
		const token = await mintCliToken(
			session,
			{ app: appOrigin, api: apiOrigin, mockCloudflare: '' },
			`ec-${name}`,
			{ lifetime: 'short' },
		)
		const env = cliEnv(token)
		const registered = JSON.parse(
			await cli(env, [
				'context',
				'register',
				'--name',
				name,
				'--json',
				'--no-install',
			]),
		) as { ecid: string }
		ecid = registered.ecid
		log(`registered ${name} (${ecid})`)
		await cli(env, ['context', 'policy', 'allow', folder, '--mode', 'rw'])
		await session.api('executionContextUpdate', {
			id: ecid,
			grant: { fs: [{ path: folder, mode: 'rw' }] },
		})
		await cli(env, ['context', 'commands', 'on', '--context', name, '--json'])
		log('host commands turned on locally')
		const lanFile = join(folder, 'lan.json')
		writeFileSync(
			lanFile,
			JSON.stringify({ name: 'e2e-lan', hosts: ['192.0.2.10'], ports: [443] }),
		)
		const defined = await reportCapability(env, [
			'context',
			'capability',
			'add',
			'lan',
			lanFile,
			'--json',
		])
		throwIfCapabilityRejected(
			defined,
			"Kody did not accept this machine's capability report:",
		)
		const told = defined.contexts.find((context) => context.id === ecid)
		if (!told) {
			throw new Error(
				"Kody did not accept this machine's capability report: context not reported",
			)
		}
		const removed = await reportCapability(env, [
			'context',
			'capability',
			'remove',
			'lan',
			'e2e-lan',
			'--json',
		])
		throwIfCapabilityRejected(
			removed,
			'Kody did not accept the capability removal:',
		)
		log('machine access definition reported to Kody and removed')
		const commandFile = join(folder, 'command.json')
		writeFileSync(
			commandFile,
			JSON.stringify({
				name: 'e2e-named',
				exec: [
					process.execPath,
					'-e',
					'console.log("named:" + process.argv[1])',
				],
				args: [[{ pattern: '[a-z]+' }]],
			}),
		)
		const named = await reportCapability(env, [
			'context',
			'capability',
			'add',
			'command',
			commandFile,
			'--json',
		])
		throwIfCapabilityRejected(named, 'Kody did not accept the named command:')
		const [lanPortLine] = (await once(lanServer.stdout, 'data')) as [Buffer]
		const lanPort = Number(String(lanPortLine).trim())
		if (!Number.isInteger(lanPort) || lanPort < 1) {
			throw new Error('The local test server did not report its port.')
		}
		writeFileSync(
			lanFile,
			JSON.stringify({
				name: 'e2e-local',
				hosts: ['127.0.0.1'],
				ports: [lanPort],
			}),
		)
		const local = await reportCapability(env, [
			'context',
			'capability',
			'add',
			'lan',
			lanFile,
			'--json',
		])
		throwIfCapabilityRejected(
			local,
			'Kody did not accept the local network destination:',
		)

		const daemon = fork(
			join(import.meta.dirname, 'daemon-host.cjs'),
			['daemon', '--context', ecid, '--api-url', apiOrigin],
			{ env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] },
		)
		const exited = once(daemon, 'exit')
		const deadline = Date.now() + 180_000
		for (;;) {
			const got = (await session.api('executionContextGet', { id: ecid })) as {
				context?: { status?: string; acceptingRuns?: boolean }
			}
			if (got?.context?.status === 'online' && got.context.acceptingRuns) break
			if (Date.now() > deadline)
				throw new Error('The daemon never came online.')
			await delay(2000)
		}
		log('daemon online')
		await changeMaxConcurrentLive(session, ecid, daemon.pid)

		writeFileSync(join(folder, 'seed.txt'), 'from the host')
		const module = join(home, 'module.ts')
		writeFileSync(
			module,
			`import { readFile, writeFile } from 'node:fs/promises'
import { kody } from 'kody:runtime'
export default async function main() {
	const folder = ${JSON.stringify(folder)}
	const sep = folder.includes('\\\\') ? '\\\\' : '/'
	const seed = await readFile(folder + sep + 'seed.txt', 'utf8')
	await writeFile(folder + sep + 'from-run.txt', 'written by the run')
	const shell = await kody.command.run({
		command: ${JSON.stringify(shellCommand)},
		cwd: folder,
	})
	const named = await kody.command.run({ capability: 'e2e-named', args: ['hello'] })
	const refused = await kody.command
		.run({ capability: 'e2e-named', args: ['hello; id'] })
		.then(() => 'ran', (error) => String(error))
	const lan = await fetch('http://127.0.0.1:${lanPort}/').then((response) => response.text())
	const lanRefused = await fetch('http://127.0.0.1:${lanPort === 65535 ? lanPort - 1 : lanPort + 1}/')
		.then(() => 'reached', (error) => 'lan-refused: ' + String(error))
	return { seed, sum: 20 + 22, shell, named: { out: named.stdout, refused }, lan, lanRefused }
}
`,
		)
		const output = await cli(env, [
			'execute',
			'--file',
			module,
			'--context',
			name,
			'--json',
		])
		log(`execute: ${output.trim().slice(0, 400)}`)
		if (!output.includes('from the host') || !output.includes('42'))
			throw new Error('The run did not return the host folder read.')
		if (
			readFileSync(join(folder, 'from-run.txt'), 'utf8') !==
			'written by the run'
		)
			throw new Error('The run did not write into the host folder.')
		log(`host folder read/write ok on ${process.platform}`)
		const shell = findShellResult(JSON.parse(output.slice(output.indexOf('{'))))
		if (shell?.exitCode !== 0 || !shell.stdout?.includes(shellMarker))
			throw new Error(`The host command did not run: ${JSON.stringify(shell)}`)
		log(`host command ok on ${process.platform}`)
		if (
			!output.includes('named:hello') ||
			!output.includes('machine_command_args_refused')
		)
			throw new Error(
				'The named command did not run, or its bad arguments were not refused.',
			)
		log(`named command ok on ${process.platform}`)
		if (
			!output.includes('lan:from-the-machine') ||
			!output.includes('lan-refused:')
		)
			throw new Error(
				'The run did not reach the named local network destination, or reached a port it does not cover.',
			)
		log(`named local network destination ok on ${process.platform}`)

		await runWorkflowStepOnContext(session)
		const bench = await runBenchmark({
			client: benchmarkClient({ origin: apiOrigin, token }),
			context: name,
			packageName: workflowPackageName,
			cloud: false,
			writes: true,
			reps: 1,
			budget: true,
		})
		const summary = process.env.GITHUB_STEP_SUMMARY
		if (summary) {
			const { markdown } = compare(
				{
					version: 1,
					rows: bench.rows.map((row) => ({ ...row, metrics: {}, cache: {} })),
				},
				bench,
			)
			appendFileSync(
				summary,
				`\n### Execution-context hop budget\n\n${markdown}\n`,
			)
		}
		log('execution-context fixture hop counts matched the budget')

		daemon.send('stop')
		const [code] = await Promise.race([
			exited,
			delay(30_000).then(() => {
				throw new Error('The daemon did not stop within 30s.')
			}),
		])
		log(`daemon stopped (exit ${code})`)
		await delay(1000)
		const left = workerdProcesses()
		if (left.length > 0)
			throw new Error(
				`workerd is still running after stop:\n${left.join('\n')}`,
			)
		log('no workerd left')
	} finally {
		if (ecid) {
			await session
				.api('executionContextRevoke', { id: ecid })
				.catch((error) => log(`revoke failed: ${error.message}`))
			await session
				.api('executionContextDelete', { id: ecid })
				.catch((error) => log(`delete failed: ${error.message}`))
			log('revoked and deleted the context')
		}
		await deleteE2ePackages(session)
		await session.close()
		lanServer.kill()
		rmSync(home, { recursive: true, force: true })
		rmSync(folder, { recursive: true, force: true })
	}
}

await main()
