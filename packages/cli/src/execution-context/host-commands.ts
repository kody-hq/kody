import { nextState } from '@kody-internal/shared/state-machine.ts'
import {
	hostCommandState,
	type HostCommandState,
} from './host-command-state.ts'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import {
	WindowsCommandError,
	isWindowsBatchFile,
	killWindowsTree,
	resolveWindowsExecutable,
	windowsFileLaunch,
	windowsShellLaunch,
	type WindowsLaunch,
	type WindowsShell,
} from './windows-command.ts'
import {
	availableSandbox,
	sandboxLaunch,
	SandboxError,
	sandboxUnavailableMessage,
	type SandboxDeclaration,
	type SandboxedLaunch,
	type SandboxKind,
} from './command-sandbox.js'
import {
	credentialDenylist,
	isDeniedPath,
	isWithin,
	deepestMount,
	type FsMount,
} from './fs-access.js'
import {
	MachineCapabilityError,
	machineCommandArgsSafeForWindowsBatch,
	resolveMachineCommand,
	type MachineCommandDefinition,
} from './machine-capabilities.js'

/**
 * Host commands (`kody.command.*`, ADR 0093): real OS processes on the
 * daemon's machine, run as the user running the daemon. Foreground commands
 * belong to one run; background jobs live in the daemon (not the run's
 * workerd), so builds can outlast the run timeout and later runs can poll or
 * kill them.
 */

type HostCommandsDenialCode =
	| 'execution_context_commands_off'
	| 'execution_context_command_not_granted'
	| 'invalid_request'
	| 'not_found'
	| 'machine_capability_off'
	| 'machine_command_args_refused'
	| 'sandbox_unavailable'
	| 'sandbox_invalid'

class HostCommandError extends Error {
	constructor(
		readonly code: HostCommandsDenialCode,
		message: string,
	) {
		super(`${message} (${code})`)
		this.name = 'HostCommandError'
	}
}

function shellOperatorOnlyError() {
	return new HostCommandError(
		'execution_context_command_not_granted',
		"Shell commands run only for this machine's operator. A command the operator shared with you runs by name: kody.command.run({ capability, args }).",
	)
}

type HostCommandSpec = {
	/**
	 * Shell command line, run with the user's shell (`$SHELL -c`, else
	 * /bin/sh). Windows: PowerShell (`pwsh`, else powershell.exe), or cmd.exe
	 * with `shell: 'cmd'`.
	 */
	command?: string
	/** Windows only: `powershell` (default) or `cmd`. */
	shell?: WindowsShell
	/** Executable to run without a shell (with `args`). */
	file?: string
	args?: Array<string>
	cwd?: string
	env?: Record<string, string>
	stdin?: string
	timeoutMs?: number
	maxOutputBytes?: number
	/**
	 * A command the machine defines by name (`kody context capability add
	 * command`). Takes `args` only: the executable, cwd and env are the
	 * definition's, and no shell is involved.
	 */
	capability?: string
}

type HostCommandLifecycle = 'status' | 'output' | 'kill' | 'list'

/**
 * Starts (`run`, `start`) are authorized and audited; lifecycle calls on
 * existing commands are authorized (grant, permission, token scope) only.
 */
type HostCommandAuthorize = (
	input:
		| {
				commandId: string
				command: string
				cwd: string
				envKeys: Array<string>
				background: boolean
				/** Set for a named command, with the caller's arguments. */
				capability?: string
				args?: Array<string>
				/** For a run that must be sandboxed: which sandbox, or `off` (the operator's `sandbox: false`). */
				sandbox?: SandboxKind | 'off'
		  }
		| { lifecycle: HostCommandLifecycle; capability?: string },
) => Promise<void>

export type HostCommandFinished = {
	commandId: string
	runId: string
	command: string
	cwd: string
	exitCode: number | null
	signal: string | null
	durationMs: number
	background: boolean
	reason:
		| 'exited'
		| 'timed_out'
		| 'killed'
		| 'cancelled'
		| 'commands_off'
		| 'spawn_failed'
}

export type HostCommandRunContext = {
	runId: string
	requesterUserId: string
	signal: AbortSignal
	authorize: HostCommandAuthorize
	/**
	 * True for a run whose requester is not the machine's operator. It can use
	 * the named commands Kody says it was granted, never the shell.
	 */
	namedOnly?: boolean
	/**
	 * `required` for a run that is not the operator's own personal work (ADR
	 * 0108): its commands run in the OS sandbox. Absent runs them as the
	 * daemon user, unsandboxed.
	 */
	sandbox?: 'required'
	requesterOrgId?: string
	hostMounts?: () => ReadonlyArray<Pick<FsMount, 'path' | 'mode'>>
}

const hostCommandLimits = {
	foregroundDefaultTimeoutMs: 60_000,
	foregroundMaxTimeoutMs: 15 * 60_000,
	backgroundDefaultTimeoutMs: 2 * 60 * 60_000,
	backgroundMaxTimeoutMs: 24 * 60 * 60_000,
	defaultOutputBytes: 256 * 1024,
	maxOutputBytes: 4 * 1024 * 1024,
	backgroundBufferBytes: 4 * 1024 * 1024,
	maxOutputReadBytes: 1024 * 1024,
	maxBackgroundJobs: 16,
	keepFinishedJobsMs: 60 * 60_000,
	maxCommandChars: 64 * 1024,
	maxStdinBytes: 5 * 1024 * 1024,
}

/** Tail-keeping byte buffer with absolute offsets. */
class OutputBuffer {
	#chunks: Array<Buffer> = []
	#size = 0
	/** Bytes ever written. */
	total = 0
	constructor(readonly capacity: number) {}

	get dropped() {
		return this.total - this.#size
	}

	write(chunk: Buffer) {
		this.total += chunk.length
		this.#chunks.push(chunk)
		this.#size += chunk.length
		while (this.#size > this.capacity && this.#chunks.length > 0) {
			const head = this.#chunks[0]!
			const over = this.#size - this.capacity
			if (head.length <= over) {
				this.#chunks.shift()
				this.#size -= head.length
			} else {
				this.#chunks[0] = head.subarray(over)
				this.#size -= over
			}
		}
	}

	/** Bytes from absolute `offset` (clamped to what is still kept). */
	read(offset: number, maxBytes: number, complete: boolean) {
		const bytes = Buffer.concat(this.#chunks)
		const all = complete ? bytes : bytes.subarray(0, utf8CompleteEnd(bytes))
		let start = Math.max(offset, this.dropped)
		// Never split a UTF-8 character across pages.
		while (
			start - this.dropped < all.length &&
			start > offset &&
			isUtf8Continuation(all[start - this.dropped]!)
		)
			start++
		let end = Math.min(start - this.dropped + maxBytes, all.length)
		if (end < all.length && isUtf8Continuation(all[end]!)) {
			let back = end
			while (back > start - this.dropped && isUtf8Continuation(all[back]!))
				back--
			if (back > start - this.dropped) end = back
			else {
				// The page is smaller than one character: finish that character.
				while (end < all.length && isUtf8Continuation(all[end]!)) end++
			}
		}
		const slice = all.subarray(start - this.dropped, end)
		return {
			text: slice.toString('utf8'),
			from: start,
			next: start + slice.length,
			skipped: start - offset,
		}
	}

	text() {
		return Buffer.concat(this.#chunks).toString('utf8')
	}
}

// Keep the run's trust boundary even when a named command opts out of confinement.
function jobScope(run: HostCommandRunContext) {
	return run.sandbox === 'required' ? (run.requesterOrgId ?? '') : null
}
function ownsJob(job: Job, run: HostCommandRunContext) {
	return job.ownerUserId === run.requesterUserId && job.scope === jobScope(run)
}
type Job = {
	scope: string | null
	id: string
	runId: string
	ownerUserId: string
	command: string
	cwd: string
	/** The named command this job runs, if it is one. */
	capability?: string
	sandbox?: SandboxKind | 'off'
	child: ChildProcess
	pid: number | undefined
	/** The child has closed, but final output cleanup can still be pending. */
	closed: boolean
	startedAt: number
	endedAt: number | null
	exitCode: number | null
	signal: string | null
	state: HostCommandState
	stdout: OutputBuffer
	stderr: OutputBuffer
	done: Promise<void>
	timer: ReturnType<typeof setTimeout> | null
	escalation?: {
		timer: ReturnType<typeof setTimeout>
		afterClose?: () => void
	}
	error: string | null
}

type PreparedCommand = {
	display: string
	cwd: string
	/** What Kody and the run see as the cwd. Empty for a named command, whose cwd stays on the machine. */
	shownCwd: string
	named?: { capability: string; args: Array<string> }
	/** The named command's sandbox declaration (`false`: the operator turned it off). */
	sandboxDeclaration?: SandboxDeclaration | false
	/** Fixed words in the named command's `exec`, never writable from its sandbox. */
	programPaths?: Array<string>
	/** The run's own variables (shell commands). */
	extraEnv: Record<string, string>
	/** The run named a cwd (shell commands); a sandboxed one without runs in its temp folder. */
	cwdGiven: boolean
	env: NodeJS.ProcessEnv
	envKeys: Array<string>
	stdin: string | undefined
	timeoutMs: number
	maxOutputBytes: number
	file: string
	argv: Array<string>
	verbatim: boolean
}

type SandboxedCommand = {
	prepared: PreparedCommand
	sandbox?: SandboxKind | 'off'
	launch?: SandboxedLaunch
}

function newCommandId() {
	return `cmd_${randomBytes(9).toString('base64url')}`
}

function clampInt(value: unknown, fallback: number, max: number, min = 1) {
	if (value === undefined || value === null) return fallback
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		throw new HostCommandError(
			'invalid_request',
			`Expected a number, got ${typeof value}.`,
		)
	}
	return Math.min(Math.max(Math.floor(value), min), max)
}

function isUtf8Continuation(byte: number) {
	return (byte & 0xc0) === 0x80
}

/** Leave only a suffix that could become valid UTF-8 with more bytes. */
function utf8CompleteEnd(bytes: Buffer) {
	let start = bytes.length - 1
	while (
		start >= Math.max(0, bytes.length - 3) &&
		isUtf8Continuation(bytes[start]!)
	)
		start--
	const lead = bytes[start]
	if (lead === undefined || lead < 0xc2 || lead > 0xf4) return bytes.length
	const width = lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4
	if (bytes.length - start >= width) return bytes.length
	const second = bytes[start + 1]
	if (
		second !== undefined &&
		((lead === 0xe0 && second < 0xa0) ||
			(lead === 0xed && second > 0x9f) ||
			(lead === 0xf0 && second < 0x90) ||
			(lead === 0xf4 && second > 0x8f))
	)
		return bytes.length
	return start
}

function shellFor(env: NodeJS.ProcessEnv) {
	const shell = env.SHELL
	return shell && isAbsolute(shell) ? shell : '/bin/sh'
}

function killTree(child: ChildProcess, signal: NodeJS.Signals) {
	// No exitCode guard: the shell leader can exit while the rest of its
	// group (e.g. `server &`) still runs and holds the pipes.
	if (child.pid === undefined) return
	if (process.platform === 'win32') {
		// No process groups or SIGTERM on Windows: end the whole tree.
		void killWindowsTree(child.pid, {
			leaderExited: child.exitCode !== null || child.signalCode !== null,
		})
		return
	}
	try {
		// Detached children lead their own process group: signal the group so
		// `npm run build` does not leave its grandchildren running.
		process.kill(-child.pid, signal)
	} catch {
		try {
			child.kill(signal)
		} catch {
			// Already gone.
		}
	}
}

/** A reaped POSIX leader can leave children without inherited pipes. Only
 * target its group. A live process with the old leader's PID means reuse. */
function signalRemainingGroup(pid: number | undefined, signal: 0 | 'SIGKILL') {
	if (process.platform === 'win32' || !pid) return false
	try {
		process.kill(pid, 0)
		return false
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return false
	}
	try {
		return process.kill(-pid, signal)
	} catch {
		return false
	}
}

function forceStop(job: Job) {
	const pending = job.escalation
	if (pending) {
		clearTimeout(pending.timer)
		delete job.escalation
	}
	if (!job.closed) killTree(job.child, 'SIGKILL')
	else if (pending) signalRemainingGroup(job.pid, 'SIGKILL')
	pending?.afterClose?.()
}

// taskkill /F ends a Windows process with exit code 1 and no signal; report
// the same `exitCode: null, signal: 'SIGKILL'` that POSIX kills produce.
function stoppedOutcome<
	T extends { code: number | null; signal: string | null },
>(outcome: T, stoppedByKody: boolean): T {
	if (!stoppedByKody || process.platform !== 'win32') return outcome
	return { ...outcome, code: null, signal: outcome.signal ?? 'SIGKILL' }
}

export type HostCommandsOptions = {
	/** This machine's local opt-in (`kody context commands on`). */
	localEnabled?: boolean
	platform?: NodeJS.Platform
	/** Folders a command may not use as its cwd; defaults to the credential denylist. */
	deniedPaths?: ReadonlyArray<string>
	/** Looks up a named command in this machine's local policy. */
	namedCommand?: (name: string) => Promise<MachineCommandDefinition | undefined>
	/** The daemon log: sandbox decisions land here. */
	log?: (line: string) => void
	/** Overrides sandbox detection (tests). */
	sandbox?: { kind: SandboxKind; program: string } | null
}

const namedCommandFields = new Set([
	'capability',
	'args',
	'timeoutMs',
	'maxOutputBytes',
])

function namedCapability(input: unknown) {
	const capability =
		typeof input === 'object' && input !== null && !Array.isArray(input)
			? (input as { capability?: unknown }).capability
			: undefined
	return capability === undefined ? null : { capability }
}

/**
 * The daemon's environment minus `KODY_*` variables (the CLI token, the
 * context key passphrase), so a command cannot read them from its env.
 */
export function inheritedCommandEnv(
	env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(env).filter(([key]) => !/^KODY_/i.test(key)),
	)
}

export class HostCommands {
	#jobs = new Map<string, Job>()
	#onFinished:
		| ((finished: HostCommandFinished) => Promise<void> | void)
		| null = null
	/** Finishes that could not be sent yet (no live connection); sent on the next reporter. */
	#unreported: Array<HostCommandFinished> = []
	#foreground = new Map<
		ChildProcess,
		{ reason: HostCommandFinished['reason']; named: boolean }
	>()
	#pendingStarts = 0
	#stopping = false
	#localEnabled: boolean
	/** The server grant's commands flag (off from website/API/CLI). */
	#grantEnabled = false
	readonly #platform: NodeJS.Platform
	readonly #deniedPaths: ReadonlyArray<string>
	readonly #namedCommand: HostCommandsOptions['namedCommand']
	readonly #log: (line: string) => void
	readonly #sandbox: HostCommandsOptions['sandbox']

	constructor(options: HostCommandsOptions = {}) {
		this.#namedCommand = options.namedCommand
		this.#log = options.log ?? (() => {})
		this.#sandbox = options.sandbox
		this.#localEnabled = options.localEnabled === true
		this.#platform = options.platform ?? process.platform
		this.#deniedPaths = options.deniedPaths ?? credentialDenylist()
	}

	/** Both layers allow commands. */
	get enabled() {
		return this.#localEnabled && this.#grantEnabled
	}

	// Turning the shell off ends shell commands. Named commands do not depend on it.
	setLocalEnabled(enabled: boolean) {
		this.#localEnabled = enabled
		if (!enabled) this.killAll('commands_off')
	}

	setGrantEnabled(enabled: boolean) {
		this.#grantEnabled = enabled
		if (!enabled) this.killAll('commands_off')
	}

	/** Clears the reporter if it is still `report` (a newer connection may own it). */
	clearReporter(
		report: (finished: HostCommandFinished) => Promise<void> | void,
	) {
		if (this.#onFinished === report) this.#onFinished = null
	}

	setReporter(
		report: ((finished: HostCommandFinished) => Promise<void> | void) | null,
	) {
		this.#onFinished = report
		if (!report) return
		const queued = this.#unreported.splice(0)
		for (const finished of queued) this.#report(finished)
	}

	/** Throws the denial a run sees when it may not run commands here. */
	assertAvailable() {
		if (!this.#localEnabled) {
			throw new HostCommandError(
				'execution_context_commands_off',
				'Host commands are off on this machine: its owner has not opted in. Turn them on on the machine with `kody context commands on` or the Kody desktop app (Machine > Allow commands).',
			)
		}
		if (!this.#grantEnabled) {
			throw new HostCommandError(
				'execution_context_commands_off',
				'Host commands were turned off for this machine (from the website, API or CLI). Its owner turns them back on on the machine with `kody context commands on` or the Kody desktop app.',
			)
		}
	}

	/** Dispatches one `kody.command.<name>(args)` call from a run. */
	async call(name: string, args: unknown, run: HostCommandRunContext) {
		const named =
			name === 'run' || name === 'start'
				? namedCapability(args) !== null
				: name === 'list'
					? true
					: await this.#authorizeNamedJob(name, args, run)
		if (!named) {
			if (run.namedOnly) throw shellOperatorOnlyError()
			this.assertAvailable()
			if (name === 'status' || name === 'output' || name === 'kill') {
				await run.authorize({ lifecycle: name })
				this.assertAvailable()
			}
		}
		switch (name) {
			case 'run':
				return await this.run(args, run)
			case 'start':
				return await this.start(args, run)
			case 'status':
				return this.status(args, run)
			case 'output':
				return this.output(args, run)
			case 'kill':
				return this.kill(args, run)
			case 'list':
				return await this.#list(run)
			default:
				throw new HostCommandError(
					'invalid_request',
					`Unknown kody.command.${name}. Use run, start, status, output, kill or list.`,
				)
		}
	}

	#ownJobs(run: HostCommandRunContext) {
		return [...this.#jobs.values()].filter((job) => ownsJob(job, run))
	}

	/**
	 * A lifecycle call on the caller's own named-command job is authorized
	 * against that command, so it works with the shell off.
	 */
	async #authorizeNamedJob(
		name: string,
		args: unknown,
		run: HostCommandRunContext,
	) {
		if (name !== 'status' && name !== 'output' && name !== 'kill') return false
		const id =
			typeof args === 'string'
				? args
				: (args as { commandId?: unknown } | null)?.commandId
		const job = typeof id === 'string' ? this.#jobs.get(id) : undefined
		if (!job?.capability || !ownsJob(job, run)) {
			return false
		}
		await run.authorize({ lifecycle: name, capability: job.capability })
		return true
	}

	/**
	 * `list` for a caller the shell rules refuse: their named-command jobs,
	 * each command authorized on its own, so a command that was removed or is
	 * no longer granted hides only its own jobs. Null when none is allowed.
	 */
	async #allowedNamedJobs(run: HostCommandRunContext) {
		const allowed = new Set<string>()
		const capabilities = new Set(
			this.#ownJobs(run).flatMap((job) =>
				job.capability ? [job.capability] : [],
			),
		)
		for (const capability of capabilities) {
			await run.authorize({ lifecycle: 'list', capability }).then(
				() => allowed.add(capability),
				() => {},
			)
		}
		return allowed.size > 0 ? allowed : null
	}

	async #list(run: HostCommandRunContext) {
		try {
			if (run.namedOnly) throw shellOperatorOnlyError()
			this.assertAvailable()
			await run.authorize({ lifecycle: 'list' })
			this.assertAvailable()
		} catch (error) {
			const allowed = await this.#allowedNamedJobs(run)
			if (!allowed) throw error
			return this.list(run, { capabilities: allowed })
		}
		return this.list(run)
	}

	async #prepareNamed(
		spec: Record<string, unknown>,
		background: boolean,
		namedOnly: boolean,
	): Promise<PreparedCommand> {
		const name = spec.capability
		if (typeof name !== 'string' || name.length === 0) {
			throw new HostCommandError(
				'invalid_request',
				'`capability` is the name of a command this machine defines.',
			)
		}
		const extra = Object.keys(spec).filter(
			(key) => !namedCommandFields.has(key),
		)
		if (extra.length > 0) {
			throw new HostCommandError(
				'invalid_request',
				`A named command takes \`args\`, \`timeoutMs\` and \`maxOutputBytes\` only. The machine's definition sets the rest, so remove ${extra.map((key) => `\`${key}\``).join(', ')}.`,
			)
		}
		const definition = await this.#namedCommand?.(name)
		if (!definition) {
			throw new HostCommandError(
				'machine_capability_off',
				`This machine defines no command named "${name}". Its owner defines one on the machine with \`kody context capability add command <file.json>\`; \`kody context capability list\` shows what is defined.`,
			)
		}
		const args = spec.args ?? []
		let resolved: ReturnType<typeof resolveMachineCommand>
		try {
			resolved = resolveMachineCommand(definition, args)
		} catch (error) {
			if (error instanceof MachineCapabilityError) {
				throw new HostCommandError(
					error.code === 'machine_command_args_refused'
						? error.code
						: 'invalid_request',
					error.message,
				)
			}
			throw error
		}
		if (background && !resolved.background) {
			throw new HostCommandError(
				'invalid_request',
				`Command "${name}" does not run in the background on this machine. Use kody.command.run.`,
			)
		}
		const cwd = resolved.cwd ?? homedir()
		const cwdStat = await stat(cwd).catch(() => null)
		if (!cwdStat?.isDirectory()) {
			throw new HostCommandError(
				'invalid_request',
				`The folder command "${name}" runs in is missing on this machine. Its owner fixes the definition's "cwd".`,
			)
		}
		const maxTimeoutMs = Math.min(
			resolved.timeoutMs,
			background
				? hostCommandLimits.backgroundMaxTimeoutMs
				: hostCommandLimits.foregroundMaxTimeoutMs,
		)
		const env = inheritedCommandEnv()
		const callerArgs = args as Array<string>
		let launch: WindowsLaunch
		if (this.#platform !== 'win32') {
			launch = { file: resolved.file, argv: resolved.args, verbatim: false }
		} else {
			const resolvedFile =
				resolveWindowsExecutable(resolved.file, env) ?? resolved.file
			if (
				namedOnly &&
				isWindowsBatchFile(resolvedFile) &&
				!machineCommandArgsSafeForWindowsBatch(definition, callerArgs)
			) {
				throw new HostCommandError(
					'machine_command_args_refused',
					`Command "${name}" targets a Windows batch file (.cmd/.bat), so non-operator runs only allow pattern arguments made of letters, digits and . _ - / \\ : = @ + ,. The machine's owner should point this command's "exec" at the real executable instead of a .cmd/.bat shim.`,
				)
			}
			try {
				launch = windowsFileLaunch(resolvedFile, resolved.args, env)
			} catch (error) {
				if (error instanceof WindowsCommandError) {
					throw new HostCommandError('invalid_request', error.message)
				}
				throw error
			}
		}
		return {
			// The name and the caller's arguments: the executable path stays here.
			display: [name, ...callerArgs].join(' '),
			cwd,
			shownCwd: '',
			named: { capability: name, args: callerArgs },
			...(definition.sandbox !== undefined
				? { sandboxDeclaration: definition.sandbox }
				: {}),
			programPaths: definition.exec,
			extraEnv: {},
			cwdGiven: true,
			env,
			envKeys: [],
			stdin: undefined,
			timeoutMs: clampInt(
				spec.timeoutMs,
				maxTimeoutMs,
				maxTimeoutMs,
				Math.min(background ? 1000 : 100, maxTimeoutMs),
			),
			maxOutputBytes: clampInt(
				spec.maxOutputBytes,
				hostCommandLimits.defaultOutputBytes,
				hostCommandLimits.maxOutputBytes,
				1024,
			),
			file: launch.file,
			argv: launch.argv,
			verbatim: launch.verbatim,
		}
	}

	async #prepare(
		input: unknown,
		background: boolean,
		namedOnly: boolean,
	): Promise<PreparedCommand> {
		if (namedCapability(input)) {
			return await this.#prepareNamed(
				input as Record<string, unknown>,
				background,
				namedOnly,
			)
		}
		const raw = typeof input === 'string' ? { command: input } : input
		const spec = (raw ?? {}) as HostCommandSpec
		if (typeof spec !== 'object' || Array.isArray(spec)) {
			throw new HostCommandError(
				'invalid_request',
				'Pass { command } or { file, args }.',
			)
		}
		const hasCommand =
			typeof spec.command === 'string' && spec.command.length > 0
		const hasFile = typeof spec.file === 'string' && spec.file.length > 0
		if (hasCommand === hasFile) {
			throw new HostCommandError(
				'invalid_request',
				'Pass exactly one of `command` (a shell command line) or `file` (an executable, with optional `args`).',
			)
		}
		const args = spec.args ?? []
		if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) {
			throw new HostCommandError(
				'invalid_request',
				'`args` must be an array of strings.',
			)
		}
		if (hasCommand && spec.args !== undefined) {
			throw new HostCommandError(
				'invalid_request',
				'`args` goes with `file`, not `command`.',
			)
		}
		const display = hasCommand
			? (spec.command as string)
			: [spec.file as string, ...args].join(' ')
		if (display.length > hostCommandLimits.maxCommandChars) {
			throw new HostCommandError('invalid_request', 'The command is too long.')
		}
		const cwd = spec.cwd ?? homedir()
		if (typeof cwd !== 'string' || !isAbsolute(cwd)) {
			throw new HostCommandError(
				'invalid_request',
				'`cwd` must be an absolute path on the machine.',
			)
		}
		const cwdStat = await stat(cwd).catch(() => null)
		if (!cwdStat?.isDirectory()) {
			throw new HostCommandError(
				'invalid_request',
				`cwd ${cwd} is not a folder on this machine.`,
			)
		}
		const realCwd = await realpath(cwd).catch(() => cwd)
		if (
			isDeniedPath(cwd, this.#deniedPaths, this.#platform) ||
			isDeniedPath(realCwd, this.#deniedPaths, this.#platform)
		) {
			throw new HostCommandError(
				'invalid_request',
				`cwd ${cwd} holds credentials (the Kody CLI login and context keys, SSH, git, cloud or package-manager logins, or the OS keyring), so commands cannot run there.`,
			)
		}
		const extraEnv = spec.env ?? {}
		if (
			typeof extraEnv !== 'object' ||
			Array.isArray(extraEnv) ||
			!Object.entries(extraEnv).every(
				([key, value]) =>
					/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === 'string',
			)
		) {
			throw new HostCommandError(
				'invalid_request',
				'`env` must map variable names to string values.',
			)
		}
		if (spec.stdin !== undefined && typeof spec.stdin !== 'string') {
			throw new HostCommandError('invalid_request', '`stdin` must be a string.')
		}
		if ((spec.stdin?.length ?? 0) > hostCommandLimits.maxStdinBytes) {
			throw new HostCommandError(
				'invalid_request',
				'`stdin` is larger than 5 MB.',
			)
		}
		const timeoutMs = background
			? clampInt(
					spec.timeoutMs,
					hostCommandLimits.backgroundDefaultTimeoutMs,
					hostCommandLimits.backgroundMaxTimeoutMs,
					1000,
				)
			: clampInt(
					spec.timeoutMs,
					hostCommandLimits.foregroundDefaultTimeoutMs,
					hostCommandLimits.foregroundMaxTimeoutMs,
					100,
				)
		const maxOutputBytes = clampInt(
			spec.maxOutputBytes,
			hostCommandLimits.defaultOutputBytes,
			hostCommandLimits.maxOutputBytes,
			1024,
		)
		if (
			spec.shell !== undefined &&
			(!hasCommand || (spec.shell !== 'powershell' && spec.shell !== 'cmd'))
		) {
			throw new HostCommandError(
				'invalid_request',
				"`shell` goes with `command` and is 'powershell' or 'cmd' (Windows only).",
			)
		}
		const env = { ...inheritedCommandEnv(), ...extraEnv }
		let launch: WindowsLaunch
		try {
			launch =
				this.#platform !== 'win32'
					? {
							file: hasCommand ? shellFor(env) : (spec.file as string),
							argv: hasCommand ? ['-c', spec.command as string] : args,
							verbatim: false,
						}
					: hasCommand
						? windowsShellLaunch(
								spec.command as string,
								spec.shell ?? 'powershell',
								env,
							)
						: windowsFileLaunch(spec.file as string, args, env)
		} catch (error) {
			if (error instanceof WindowsCommandError) {
				throw new HostCommandError('invalid_request', error.message)
			}
			throw error
		}
		return {
			display,
			cwd,
			shownCwd: cwd,
			extraEnv,
			cwdGiven: spec.cwd !== undefined,
			env,
			envKeys: Object.keys(extraEnv).sort(),
			stdin: spec.stdin,
			timeoutMs,
			maxOutputBytes,
			file: launch.file,
			argv: launch.argv,
			verbatim: launch.verbatim,
		}
	}

	/**
	 * Wraps the launch in the OS sandbox when the run must be sandboxed (ADR
	 * 0108). Refuses, before Kody is asked, when the machine has no sandbox.
	 */
	async #applySandbox(
		prepared: PreparedCommand,
		run: HostCommandRunContext,
	): Promise<SandboxedCommand> {
		if (run.sandbox !== 'required') return { prepared }
		if (prepared.sandboxDeclaration === false) {
			this.#log(
				`Command "${prepared.named?.capability}" runs unsandboxed for run ${run.runId}, which is not your personal work: its definition sets "sandbox": false.`,
			)
			return { prepared, sandbox: 'off' }
		}
		const sandbox =
			this.#sandbox === undefined
				? availableSandbox(this.#platform)
				: this.#sandbox
		if (!sandbox) {
			throw new HostCommandError(
				'sandbox_unavailable',
				sandboxUnavailableMessage(this.#platform),
			)
		}
		const cwd = prepared.cwdGiven ? await realpath(prepared.cwd) : null
		let readOnlyFolders: Array<string> = []
		let cwdWritable = true
		if (!prepared.named && cwd !== null) {
			// A run's shell may write its cwd only inside a host folder it may write.
			const mounts = run.hostMounts?.() ?? []
			cwdWritable = deepestMount(mounts, cwd, this.#platform)?.mode === 'rw'
			if (cwdWritable)
				readOnlyFolders = mounts
					.filter(
						(m) => m.mode === 'ro' && isWithin(m.path, cwd, this.#platform),
					)
					.map((m) => m.path)
		}
		let launch: SandboxedLaunch
		try {
			launch = await sandboxLaunch({
				declaration: prepared.sandboxDeclaration || {},
				file: prepared.file,
				argv: prepared.argv,
				cwd,
				cwdWritable,
				readOnlyFolders,
				baseEnv: inheritedCommandEnv(),
				extraEnv: prepared.extraEnv,
				...(prepared.programPaths
					? { programPaths: prepared.programPaths }
					: {}),
				platform: this.#platform,
				sandbox,
				what: prepared.named
					? `Command "${prepared.named.capability}"`
					: 'This command',
			})
		} catch (error) {
			if (error instanceof SandboxError) {
				throw new HostCommandError(error.code, error.message)
			}
			throw error
		}
		return {
			prepared: {
				...prepared,
				file: launch.file,
				argv: launch.argv,
				env: launch.env,
				cwd: launch.cwd,
				shownCwd: prepared.named ? prepared.shownCwd : launch.cwd,
			},
			sandbox: launch.kind,
			launch,
		}
	}

	#spawn(prepared: PreparedCommand) {
		// Shutdown can land while preparation or the start request is pending.
		// Such a child would miss the daemon's last killAll pass.
		if (this.#stopping) {
			throw new HostCommandError('invalid_request', 'The daemon is stopping.')
		}
		const child = spawn(prepared.file, prepared.argv, {
			cwd: prepared.cwd,
			env: prepared.env,
			// POSIX: own a process group so killTree reaches grandchildren.
			// Windows: taskkill /T walks the tree; detached would open a console.
			detached: this.#platform !== 'win32',
			windowsHide: true,
			windowsVerbatimArguments: prepared.verbatim,
			stdio: [prepared.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
		})
		if (prepared.stdin !== undefined && child.stdin) {
			child.stdin.on('error', () => {})
			child.stdin.end(prepared.stdin)
		}
		return child
	}

	#report(finished: HostCommandFinished) {
		const report = this.#onFinished
		const requeue = () => {
			// A newer socket may have already flushed the backlog while the
			// old send was in flight. Retry only across a reporter change.
			if (this.#onFinished && this.#onFinished !== report) {
				this.#report(finished)
				return
			}
			if (this.#unreported.length < 256) this.#unreported.push(finished)
		}
		if (!report) return requeue()
		try {
			void Promise.resolve(report(finished)).catch(requeue)
		} catch {
			requeue()
		}
	}

	async run(raw: unknown, run: HostCommandRunContext) {
		const sandboxed = await this.#applySandbox(
			await this.#prepare(raw, false, Boolean(run.namedOnly)),
			run,
		)
		const { prepared } = sandboxed
		const commandId = newCommandId()
		try {
			await run.authorize({
				commandId,
				command: prepared.display,
				cwd: prepared.shownCwd,
				envKeys: prepared.envKeys,
				background: false,
				...prepared.named,
				...(sandboxed.sandbox ? { sandbox: sandboxed.sandbox } : {}),
			})
			if (!prepared.named) this.assertAvailable()
		} catch (error) {
			await sandboxed.launch?.dispose()
			throw error
		}
		const startedAt = Date.now()
		const stdout = new OutputBuffer(prepared.maxOutputBytes)
		const stderr = new OutputBuffer(prepared.maxOutputBytes)
		const ended = {
			reason: 'exited' as HostCommandFinished['reason'],
			named: prepared.named !== undefined,
		}
		let child
		try {
			child = this.#spawn(prepared)
		} catch (error) {
			await sandboxed.launch?.dispose()
			throw error
		}
		this.#foreground.set(child, ended)
		child.stdout?.on('data', (chunk: Buffer) => stdout.write(chunk))
		child.stderr?.on('data', (chunk: Buffer) => stderr.write(chunk))
		const timer = setTimeout(() => {
			ended.reason = 'timed_out'
			killTree(child, 'SIGKILL')
		}, prepared.timeoutMs)
		const onAbort = () => {
			ended.reason = 'cancelled'
			killTree(child, 'SIGKILL')
		}
		run.signal.addEventListener('abort', onAbort, { once: true })
		if (run.signal.aborted) onAbort()
		const exited = await new Promise<{
			code: number | null
			signal: string | null
			error?: string
		}>((resolve) => {
			child.once('error', (error) =>
				resolve({ code: null, signal: null, error: error.message }),
			)
			child.once('close', (code, signal) => resolve({ code, signal }))
		})
		const outcome = stoppedOutcome(exited, ended.reason !== 'exited')
		clearTimeout(timer)
		await this.#disposeSandbox(sandboxed.launch, stderr)
		this.#foreground.delete(child)
		run.signal.removeEventListener('abort', onAbort)
		if (outcome.error) ended.reason = 'spawn_failed'
		const durationMs = Date.now() - startedAt
		this.#report({
			commandId,
			runId: run.runId,
			command: prepared.display,
			cwd: prepared.shownCwd,
			exitCode: outcome.code,
			signal: outcome.signal,
			durationMs,
			background: false,
			reason: ended.reason,
		})
		if (outcome.error) {
			throw new HostCommandError(
				'invalid_request',
				`Could not start the command: ${outcome.error}`,
			)
		}
		return {
			commandId,
			exitCode: outcome.code,
			signal: outcome.signal,
			timedOut: ended.reason === 'timed_out',
			stdout: stdout.text(),
			stderr: stderr.text(),
			stdoutTruncated: stdout.dropped > 0,
			stderrTruncated: stderr.dropped > 0,
			durationMs,
			...(sandboxed.sandbox ? { sandbox: sandboxed.sandbox } : {}),
		}
	}

	/** Ends the command's sandbox and notes refused hosts in its stderr. */
	async #disposeSandbox(
		launch: SandboxedLaunch | undefined,
		stderr: OutputBuffer,
	) {
		if (!launch) return
		const { refusedHosts } = await launch
			.dispose()
			.catch(() => ({ refusedHosts: [] as Array<string> }))
		if (refusedHosts.length > 0) {
			stderr.write(
				Buffer.from(
					`\n[kody sandbox] refused network access to ${refusedHosts.join(', ')}. The machine's operator allows hosts in the command's "sandbox.network".\n`,
				),
			)
		}
	}

	async start(raw: unknown, run: HostCommandRunContext) {
		this.#sweep()
		const running = this.runningBackground()
		if (running >= hostCommandLimits.maxBackgroundJobs) {
			throw new HostCommandError(
				'invalid_request',
				`This machine already runs ${running} background commands. Wait for one to finish or use kody.command.kill.`,
			)
		}
		this.#pendingStarts++
		let prepared: PreparedCommand
		let sandboxed: SandboxedCommand | undefined
		let commandId: string
		let child: ChildProcess
		try {
			sandboxed = await this.#applySandbox(
				await this.#prepare(raw, true, Boolean(run.namedOnly)),
				run,
			)
			prepared = sandboxed.prepared
			commandId = newCommandId()
			await run.authorize({
				commandId,
				command: prepared.display,
				cwd: prepared.shownCwd,
				envKeys: prepared.envKeys,
				background: true,
				...prepared.named,
				...(sandboxed.sandbox ? { sandbox: sandboxed.sandbox } : {}),
			})
			if (!prepared.named) this.assertAvailable()
			child = this.#spawn(prepared)
		} catch (error) {
			await sandboxed?.launch?.dispose()
			throw error
		} finally {
			this.#pendingStarts--
		}
		const launch = sandboxed.launch
		const job: Job = {
			id: commandId,
			runId: run.runId,
			ownerUserId: run.requesterUserId,
			scope: jobScope(run),
			command: prepared.display,
			cwd: prepared.shownCwd,
			...(prepared.named ? { capability: prepared.named.capability } : {}),
			...(sandboxed.sandbox ? { sandbox: sandboxed.sandbox } : {}),
			child,
			pid: child.pid,
			closed: false,
			startedAt: Date.now(),
			endedAt: null,
			exitCode: null,
			signal: null,
			state: 'running',
			stdout: new OutputBuffer(hostCommandLimits.backgroundBufferBytes),
			stderr: new OutputBuffer(hostCommandLimits.backgroundBufferBytes),
			done: Promise.resolve(),
			timer: null,
			error: null,
		}
		child.stdout?.on('data', (chunk: Buffer) => job.stdout.write(chunk))
		child.stderr?.on('data', (chunk: Buffer) => job.stderr.write(chunk))
		job.timer = setTimeout(() => {
			if (job.state !== 'running') return
			nextState(hostCommandState, job.state, { type: 'TIMEOUT' })
			job.state = 'timed_out'
			killTree(child, 'SIGKILL')
		}, prepared.timeoutMs)
		job.timer.unref?.()
		job.done = new Promise<void>((resolve) => {
			const finish = (
				code: number | null,
				signal: string | null,
				error?: string,
			) => {
				;({ code, signal } = stoppedOutcome(
					{ code, signal },
					job.state === 'killed' || job.state === 'timed_out',
				))
				job.endedAt = Date.now()
				job.exitCode = code
				job.signal = signal
				if (error) {
					nextState(hostCommandState, job.state, { type: 'SPAWN_ERROR' })
					job.state = 'failed'
					job.error = error
				} else if (job.state === 'running') {
					nextState(hostCommandState, job.state, { type: 'EXIT' })
					job.state = 'exited'
				}
				this.#report({
					commandId,
					runId: job.runId,
					command: job.command,
					cwd: job.cwd,
					exitCode: code,
					signal,
					durationMs: job.endedAt - job.startedAt,
					background: true,
					reason:
						job.state === 'failed'
							? 'spawn_failed'
							: job.state === 'killed'
								? job.error === 'commands_off'
									? 'commands_off'
									: 'killed'
								: job.state === 'timed_out'
									? 'timed_out'
									: 'exited',
				})
				resolve()
			}
			const settled = (then: () => void) => {
				// A spawn failure can emit both error and close. Stop the clock
				// before awaiting cleanup so a timely exit cannot time out.
				if (job.closed) return
				job.closed = true
				if (job.timer) clearTimeout(job.timer)
				const cleanup = () =>
					void this.#disposeSandbox(launch, job.stderr).then(then)
				if (job.escalation) {
					// A parent can exit on TERM while a child in the same group
					// ignores it. Keep the slot and the original grace deadline.
					if (signalRemainingGroup(job.pid, 0)) {
						job.escalation.afterClose = cleanup
						job.escalation.timer.ref?.()
						return
					}
					clearTimeout(job.escalation.timer)
					delete job.escalation
				}
				cleanup()
			}
			child.once('error', (error) =>
				settled(() => finish(null, null, error.message)),
			)
			child.once('close', (code, signal) => settled(() => finish(code, signal)))
		})
		this.#jobs.set(commandId, job)
		return {
			commandId,
			pid: job.pid ?? null,
			startedAt: new Date(job.startedAt).toISOString(),
			timeoutMs: prepared.timeoutMs,
		}
	}

	#job(raw: unknown, run: HostCommandRunContext) {
		const id =
			typeof raw === 'string'
				? raw
				: (raw as { commandId?: unknown } | null)?.commandId
		const job = typeof id === 'string' ? this.#jobs.get(id) : undefined
		// Another user's job looks the same as no job.
		if (!job || !ownsJob(job, run)) {
			throw new HostCommandError(
				'not_found',
				`No background command ${String(id)} on this machine for you. kody.command.list() shows yours.`,
			)
		}
		return job
	}

	#describe(job: Job) {
		return {
			commandId: job.id,
			command: job.command,
			cwd: job.cwd,
			state: job.state,
			pid: job.pid ?? null,
			exitCode: job.exitCode,
			signal: job.signal,
			startedAt: new Date(job.startedAt).toISOString(),
			endedAt:
				job.endedAt === null ? null : new Date(job.endedAt).toISOString(),
			durationMs: (job.endedAt ?? Date.now()) - job.startedAt,
			stdoutBytes: job.stdout.total,
			stderrBytes: job.stderr.total,
			...(job.capability ? { capability: job.capability } : {}),
			...(job.sandbox ? { sandbox: job.sandbox } : {}),
			...(job.error && job.state === 'failed' ? { error: job.error } : {}),
		}
	}

	status(raw: unknown, run: HostCommandRunContext) {
		return this.#describe(this.#job(raw, run))
	}

	output(raw: unknown, run: HostCommandRunContext) {
		const job = this.#job(raw, run)
		const input = (typeof raw === 'object' && raw ? raw : {}) as {
			stdoutOffset?: unknown
			stderrOffset?: unknown
			maxBytes?: unknown
		}
		const maxBytes = clampInt(
			input.maxBytes,
			hostCommandLimits.defaultOutputBytes,
			hostCommandLimits.maxOutputReadBytes,
		)
		const complete = job.endedAt !== null
		const stdout = job.stdout.read(
			clampInt(input.stdoutOffset, 0, Number.MAX_SAFE_INTEGER, 0),
			maxBytes,
			complete,
		)
		const stderr = job.stderr.read(
			clampInt(input.stderrOffset, 0, Number.MAX_SAFE_INTEGER, 0),
			maxBytes,
			complete,
		)
		return {
			commandId: job.id,
			state: job.state,
			exitCode: job.exitCode,
			stdout: stdout.text,
			stderr: stderr.text,
			stdoutOffset: stdout.next,
			stderrOffset: stderr.next,
			stdoutSkipped: stdout.skipped,
			stderrSkipped: stderr.skipped,
			done:
				complete &&
				stdout.next >= job.stdout.total &&
				stderr.next >= job.stderr.total,
		}
	}

	kill(raw: unknown, run: HostCommandRunContext) {
		const job = this.#job(raw, run)
		const requested = (raw as { signal?: unknown } | null)?.signal
		const signal: NodeJS.Signals =
			requested === 'SIGINT' ||
			requested === 'SIGKILL' ||
			requested === 'SIGTERM'
				? requested
				: 'SIGTERM'
		if (!job.closed && job.state === 'running') {
			nextState(hostCommandState, job.state, { type: 'KILL' })
			job.state = 'killed'
			if (job.timer) clearTimeout(job.timer)
			killTree(job.child, signal)
			if (signal !== 'SIGKILL') {
				const timer = setTimeout(() => forceStop(job), 5000)
				timer.unref?.()
				job.escalation = { timer }
			}
		} else if (signal === 'SIGKILL' && job.escalation) {
			forceStop(job)
		}
		return this.#describe(job)
	}

	list(
		run: HostCommandRunContext,
		options: { capabilities?: ReadonlySet<string> } = {},
	) {
		this.#sweep()
		return {
			commands: this.#ownJobs(run)
				.filter(
					(job) =>
						!options.capabilities ||
						(job.capability !== undefined &&
							options.capabilities.has(job.capability)),
				)
				.map((job) => this.#describe(job)),
		}
	}

	/** Commands were turned off (or the daemon stops): end every background job. */
	killAll(reason: 'commands_off' | 'shutdown') {
		if (reason === 'shutdown') this.#stopping = true
		const spared = (named: boolean) => named && reason === 'commands_off'
		for (const [child, ended] of this.#foreground) {
			if (spared(ended.named)) continue
			ended.reason = reason === 'commands_off' ? 'commands_off' : 'cancelled'
			killTree(child, 'SIGKILL')
		}
		for (const job of this.#jobs.values()) {
			if (spared(job.capability !== undefined)) continue
			if (job.closed && !job.escalation) continue
			if (job.state === 'running') {
				nextState(hostCommandState, job.state, { type: 'KILL' })
				job.state = 'killed'
				job.error = reason === 'commands_off' ? 'commands_off' : null
			}
			// Do not leave a child in its grace period when the daemon stops.
			if (job.timer) clearTimeout(job.timer)
			forceStop(job)
		}
	}

	/** Reserve a slot from start through process exit and final output cleanup.
	 * A kill request changes the reported state before the child has exited. */
	runningBackground() {
		let count = this.#pendingStarts
		for (const job of this.#jobs.values()) if (job.endedAt === null) count++
		return count
	}

	async idle() {
		await Promise.all([...this.#jobs.values()].map((job) => job.done))
	}

	#sweep() {
		const cutoff = Date.now() - hostCommandLimits.keepFinishedJobsMs
		for (const [id, job] of this.#jobs) {
			if (job.endedAt !== null && job.endedAt < cutoff) this.#jobs.delete(id)
		}
	}
}
