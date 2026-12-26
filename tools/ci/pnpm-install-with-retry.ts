import { spawn } from 'node:child_process'
import { isExecutedDirectly, resolvePnpmCommand } from '../node-runtime.ts'
import { isRetryablePnpmInstallFailure } from './retry-classifiers.ts'

export const pnpmInstallRetryMaxAttempts = 3
export const pnpmInstallRetryBaseDelayMs = 5_000

export type PnpmInstallAttemptResult = {
	status: number
	output: string
}

export type PnpmInstallRun = (
	extraArgs: ReadonlyArray<string>,
	env?: NodeJS.ProcessEnv,
) => PnpmInstallAttemptResult | Promise<PnpmInstallAttemptResult>

function sleep(ms: number) {
	return new Promise<void>((resolve) => {
		setTimeout(resolve, ms)
	})
}

/**
 * Stream pnpm install while keeping the last pipe chunks so a retry decision can
 * read `ECONNRESET` after the child closes. Node built-ins only: setup-validate
 * runs this before `node_modules` exists.
 */
/**
 * `pnpm` on Windows may be a `.cmd` shim, which needs a shell; Unix `pnpm` does not. Kept as a pure
 * helper so tests can lock the platform branch without spawning pnpm.
 */
export function spawnPnpmInstallShellOption(
	platform: NodeJS.Platform = process.platform,
) {
	return platform === 'win32'
}

export function spawnPnpmInstall(
	extraArgs: ReadonlyArray<string> = [],
	env?: NodeJS.ProcessEnv,
	forwardTo: {
		stdout?: NodeJS.WritableStream
		stderr?: NodeJS.WritableStream
	} = {},
): Promise<PnpmInstallAttemptResult> {
	const stdout = forwardTo.stdout ?? process.stdout
	const stderr = forwardTo.stderr ?? process.stderr
	return new Promise((resolve) => {
		const chunks: Array<string> = []
		const child = spawn(
			resolvePnpmCommand(),
			['install', '--frozen-lockfile', ...extraArgs],
			{
				env,
				stdio: ['inherit', 'pipe', 'pipe'],
				// Node refuses to spawn a `pnpm.cmd` shim without a shell on Windows. With
				// shell enabled, only pass trusted fixed args (CI passes none or
				// `--prefer-online`); an argv array is not a shell-safety boundary.
				shell: spawnPnpmInstallShellOption(),
			},
		)
		function forward(
			stream: NodeJS.ReadableStream | null,
			dest: NodeJS.WritableStream,
		) {
			if (!stream) return
			stream.on('data', (chunk: Buffer | string) => {
				const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
				chunks.push(text)
				dest.write(chunk)
			})
		}
		forward(child.stdout, stdout)
		forward(child.stderr, stderr)
		let settled = false
		function finish(result: PnpmInstallAttemptResult) {
			if (settled) return
			settled = true
			resolve(result)
		}
		child.once('error', (error) => {
			finish({
				status: 1,
				output: `${chunks.join('')}${error.message}`,
			})
		})
		child.once('close', (code) => {
			finish({
				status: code ?? 1,
				output: chunks.join(''),
			})
		})
	})
}

export async function runPnpmInstallWithRetry(
	input: {
		extraArgs?: ReadonlyArray<string>
		env?: NodeJS.ProcessEnv
		maxAttempts?: number
		baseDelayMs?: number
		sleep?: (ms: number) => Promise<void>
		run?: PnpmInstallRun
		log?: (line: string) => void
	} = {},
) {
	const extraArgs = input.extraArgs ?? []
	const maxAttempts = input.maxAttempts ?? pnpmInstallRetryMaxAttempts
	const baseDelayMs = input.baseDelayMs ?? pnpmInstallRetryBaseDelayMs
	const wait = input.sleep ?? sleep
	const run = input.run ?? spawnPnpmInstall
	const log =
		input.log ??
		((line) => {
			console.log(line)
		})

	let last = await run(extraArgs, input.env)
	for (let attempt = 1; attempt < maxAttempts; attempt += 1) {
		if (last.status === 0) return last
		if (!isRetryablePnpmInstallFailure(last.output)) {
			return last
		}
		const delayMs = baseDelayMs * 2 ** (attempt - 1)
		log(
			`::warning::pnpm install hit a transient registry network error; retrying (attempt ${String(attempt + 1)}/${String(maxAttempts)}) in ${String(delayMs / 1000)}s.`,
		)
		await wait(delayMs)
		last = await run(extraArgs, input.env)
	}
	return last
}

export async function main(args = process.argv.slice(2)) {
	const extraArgs = args[0] === '--' ? args.slice(1) : args
	const result = await runPnpmInstallWithRetry({ extraArgs })
	process.exitCode = result.status === 0 ? 0 : result.status
}

if (isExecutedDirectly(import.meta.url)) {
	await main()
}
