import { compareVersions } from './auto-update.js'
import { execFileSync } from 'node:child_process'
import type { ConnectionState } from './health.js'
import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { killProcessTree, windowsCommandLine } from '../process-tree.js'
import { contextDir } from './keystore.js'
import { managedEnvComment, unitWithoutEnv } from './service-env.js'
import { nodeUpgradeHint, stableNodePath } from './node-path.js'

/**
 * `kody daemon install`: run one execution context's daemon as a per-user
 * background service (systemd --user on Linux, a LaunchAgent on macOS, a
 * per-user Task Scheduler task at logon on Windows) so it survives reboots
 * and crashes. The daemon unwraps its own machine key at start. Extra
 * environment variables are stored in the service definition, not the keystore.
 */

export type ServiceManager = 'systemd' | 'launchd' | 'taskscheduler'

/** Set in the unit so the daemon knows it runs as a service. */
export const serviceEnvVar = 'KODY_DAEMON_SERVICE'

/**
 * The daemon exits 0 only when it should stay stopped: a stop it was asked
 * for, or a context Kody revoked or deleted. systemd skips the restart for
 * it (RestartPreventExitStatus) and launchd only keeps a failed job alive
 * (KeepAlive SuccessfulExit=false), and the Windows task's launcher loop
 * stops on it, so a revoked context is never relaunched.
 */
export const stayStoppedExitCode = 0

export function serviceManagerFor(
	platform: NodeJS.Platform = process.platform,
) {
	if (platform === 'linux') return 'systemd' as const
	if (platform === 'darwin') return 'launchd' as const
	if (platform === 'win32') return 'taskscheduler' as const
	return null
}

export function isServiceManager(value: unknown): value is ServiceManager {
	return value === 'systemd' || value === 'launchd' || value === 'taskscheduler'
}

export const unsupportedPlatformMessage =
	'Running kody daemon as a background service is supported on Linux (systemd), macOS (launchd), and Windows (Task Scheduler). Keep `kody daemon` running in a terminal on this machine instead.'

function serviceName(ecid: string) {
	return `kody-daemon-${ecid}`
}

function launchdLabel(ecid: string) {
	return `codes.kody.daemon.${ecid}`
}

/** The task's full Task Scheduler name, in a `\\Kody\\` folder of its own. */
function scheduledTaskName(ecid: string) {
	return `\\Kody\\${serviceName(ecid)}`
}

export type ServicePaths = {
	manager: ServiceManager
	unitPath: string
	logPath: string
	statePath: string
	stoppedPath: string
	/** Written by `kody daemon stop`, removed by start/restart/install. */
	stopRequestedPath: string
	workingDir: string
}

/**
 * Present once Kody refused this context for good (revoked or deleted). The
 * daemon, `kody context revoke|delete`, and any signed call Kody rejects that
 * way write it; name lookups and per-context commands skip such contexts.
 */
function contextStoppedPath(apiUrl: string, ecid: string) {
	return join(contextDir(apiUrl, ecid), 'stopped.json')
}

export function markContextGoneForGood(
	apiUrl: string,
	ecid: string,
	reason: 'revoked' | 'deleted',
) {
	writeJson(contextStoppedPath(apiUrl, ecid), {
		reason:
			reason === 'revoked'
				? 'Kody revoked this context'
				: 'Kody no longer knows this context (deleted)',
		at: new Date().toISOString(),
	})
}

export function isContextGoneForGood(apiUrl: string, ecid: string) {
	return existsSync(contextStoppedPath(apiUrl, ecid))
}

export function servicePaths(input: {
	apiUrl: string
	ecid: string
	manager: ServiceManager
	home?: string
	env?: NodeJS.ProcessEnv
}): ServicePaths {
	const home = input.home ?? homedir()
	const env = input.env ?? process.env
	const dir = contextDir(input.apiUrl, input.ecid)
	return {
		manager: input.manager,
		unitPath:
			input.manager === 'taskscheduler'
				? join(dir, 'daemon-task.ps1')
				: input.manager === 'systemd'
					? join(
							env.XDG_CONFIG_HOME || join(home, '.config'),
							'systemd',
							'user',
							`${serviceName(input.ecid)}.service`,
						)
					: join(
							home,
							'Library',
							'LaunchAgents',
							`${launchdLabel(input.ecid)}.plist`,
						),
		logPath: join(dir, 'daemon.log'),
		statePath: join(dir, 'daemon.json'),
		stoppedPath: contextStoppedPath(input.apiUrl, input.ecid),
		stopRequestedPath: join(dir, 'stop-requested.json'),
		workingDir: dir,
	}
}

/** Paths that only exist for one `npx` / `pnpm dlx` / `bunx` run. */
export function ephemeralRuntimeReason(
	entryPath: string,
	tmp: string | null = tmpdir(),
) {
	const parts = entryPath.split(/[\\/]+/)
	if (parts.includes('_npx')) return 'npx'
	if (parts.some((part) => part === 'dlx' || part.startsWith('dlx-'))) {
		return 'pnpm dlx'
	}
	if (parts.some((part) => part.startsWith('bunx-'))) return 'bunx'
	if (tmp && entryPath.startsWith(tmp + sep)) return 'a temporary directory'
	return null
}

export const npxRefusal = (how: string) =>
	`This kody CLI is running from ${how}, which is deleted after the command ends, so a background service could not start it again. Install the CLI globally first:\n  npm install -g @kodycodes/cli\nthen run:\n  kody daemon install`

export type DaemonProgram = {
	node: string
	entry: string
	version: string
}

/**
 * The CLI entry this process runs (symlinks resolved) and the path of its
 * node that survives a Node.js upgrade.
 */
export function currentProgram(version: string): DaemonProgram {
	const entry = process.argv[1] ?? ''
	let resolved = entry
	try {
		resolved = realpathSync(entry)
	} catch {}
	return { node: stableNodePath(process.execPath), entry: resolved, version }
}

export type UnitInput = {
	ecid: string
	contextName: string
	apiUrl: string
	program: DaemonProgram
	paths: ServicePaths
	env?: NodeJS.ProcessEnv
	platform?: NodeJS.Platform
	/** `kody daemon env` variables plus hand-added ones kept from the old file. */
	extraEnv?: Record<string, string>
	/** Keys set with `kody daemon env`, recorded in the file. */
	managedEnvKeys?: Array<string>
}

function daemonArgs(input: UnitInput) {
	return [
		input.program.entry,
		'daemon',
		'--context',
		input.ecid,
		'--api-url',
		input.apiUrl,
	]
}

/** Services do not see the login shell's PATH; give them a fixed one. */
function servicePath(input: { node: string; platform?: NodeJS.Platform }) {
	const platform = input.platform ?? process.platform
	const dirs = [
		dirname(input.node),
		...(platform === 'darwin' ? ['/opt/homebrew/bin'] : []),
		'/usr/local/bin',
		'/usr/bin',
		'/bin',
		'/usr/sbin',
		'/sbin',
	]
	return [...new Set(dirs)].join(platform === 'win32' ? ';' : ':')
}

/** Built-in settings plus configured variables carried in the service definition. */
function serviceEnvironment(input: UnitInput) {
	const base = kodyServiceEnvironment(input)
	const extra = Object.entries(input.extraEnv ?? {}).filter(
		([key]) => !(key in base),
	)
	return { ...base, ...Object.fromEntries(extra) }
}

function kodyServiceEnvironment(input: UnitInput): Record<string, string> {
	const env = input.env ?? process.env
	// A logon task already runs in the user's own environment, PATH included.
	if (input.paths.manager === 'taskscheduler') {
		return {
			[serviceEnvVar]: input.paths.manager,
			...(env.XDG_CONFIG_HOME ? { XDG_CONFIG_HOME: env.XDG_CONFIG_HOME } : {}),
		}
	}
	return {
		PATH: servicePath({
			node: input.program.node,
			...(input.platform ? { platform: input.platform } : {}),
		}),
		[serviceEnvVar]: input.paths.manager,
		...(env.XDG_CONFIG_HOME ? { XDG_CONFIG_HOME: env.XDG_CONFIG_HOME } : {}),
	}
}

function systemdQuote(value: string) {
	return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`
}

/** Path settings take the value literally (no quotes); only % is special. */
function systemdPath(value: string) {
	return value.replace(/[\n\r]/g, '').replace(/%/g, '%%')
}

function envCommentLines(input: UnitInput, before: string, after = '') {
	const comment = managedEnvComment(input.managedEnvKeys ?? [])
	return comment ? [`${before}${comment}${after}`] : []
}

export function systemdUnit(input: UnitInput) {
	const env = serviceEnvironment(input)
	return [
		'# Written by `kody daemon install`. Re-run it to repair; remove with `kody daemon uninstall`.',
		...envCommentLines(input, '# '),
		'[Unit]',
		`Description=Kody execution context ${input.contextName.replace(/[\n\r]/g, ' ')} (${input.ecid})`,
		'Documentation=https://kody.codes/docs/execution-contexts',
		'StartLimitIntervalSec=300',
		'StartLimitBurst=5',
		'',
		'[Service]',
		'Type=simple',
		`ExecStart=${[input.program.node, ...daemonArgs(input)].map(systemdQuote).join(' ')}`,
		`WorkingDirectory=${systemdPath(input.paths.workingDir)}`,
		...Object.entries(env).map(
			([key, value]) => `Environment=${systemdQuote(`${key}=${value}`)}`,
		),
		'Restart=always',
		'RestartSec=10',
		`RestartPreventExitStatus=${stayStoppedExitCode}`,
		'TimeoutStopSec=90',
		`StandardOutput=append:${systemdPath(input.paths.logPath)}`,
		`StandardError=append:${systemdPath(input.paths.logPath)}`,
		'',
		'[Install]',
		'WantedBy=default.target',
		'',
	].join('\n')
}

function xml(value: string) {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
}

export function launchdPlist(input: UnitInput) {
	const env = serviceEnvironment(input)
	const strings = (values: Array<string>) =>
		values.map((value) => `\t\t<string>${xml(value)}</string>`).join('\n')
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by \`kody daemon install\`. Re-run it to repair; remove with \`kody daemon uninstall\`. -->
${envCommentLines(input, '<!-- ', ' -->')
	.map((line) => `${line}\n`)
	.join('')}<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${xml(launchdLabel(input.ecid))}</string>
	<key>ProgramArguments</key>
	<array>
${strings([input.program.node, ...daemonArgs(input)])}
	</array>
	<key>EnvironmentVariables</key>
	<dict>
${Object.entries(env)
	.map(
		([key, value]) =>
			`\t\t<key>${xml(key)}</key>\n\t\t<string>${xml(value)}</string>`,
	)
	.join('\n')}
	</dict>
	<key>WorkingDirectory</key>
	<string>${xml(input.paths.workingDir)}</string>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<dict>
		<key>SuccessfulExit</key>
		<false/>
	</dict>
	<key>ThrottleInterval</key>
	<integer>10</integer>
	<key>ExitTimeOut</key>
	<integer>90</integer>
	<key>ProcessType</key>
	<string>Interactive</string>
	<key>StandardOutPath</key>
	<string>${xml(input.paths.logPath)}</string>
	<key>StandardErrorPath</key>
	<string>${xml(input.paths.logPath)}</string>
</dict>
</plist>
`
}

function powershellQuote(value: string) {
	return `'${value.replace(/[\n\r]/g, '').replace(/'/g, "''")}'`
}

/**
 * The Windows "unit": the script the logon task runs. Task Scheduler only
 * restarts a task that fails to launch, not one that exits non-zero, so the
 * script is the supervisor: it relaunches the daemon after a crash and stops
 * on the stay-stopped exit code. The daemon writes its own log.
 */
export function taskSchedulerScript(input: UnitInput) {
	const env = serviceEnvironment(input)
	// The BOM makes Windows PowerShell 5.1 read UTF-8 instead of the ANSI code
	// page, so non-ASCII profile paths (a user named José) survive.
	return [
		'\ufeff# Written by `kody daemon install`. Re-run it to repair; remove with `kody daemon uninstall`.',
		`# Kody execution context ${input.contextName.replace(/[\n\r]/g, ' ')} (${input.ecid})`,
		...envCommentLines(input, '# '),
		...Object.entries(env).map(
			([key, value]) => `$env:${key} = ${powershellQuote(value)}`,
		),
		`Set-Location -LiteralPath ${powershellQuote(input.paths.workingDir)}`,
		'while ($true) {',
		`\t& ${[input.program.node, ...daemonArgs(input)].map(powershellQuote).join(' ')}`,
		`\tif ($LASTEXITCODE -eq ${stayStoppedExitCode}) { break }`,
		'\tStart-Sleep -Seconds 10',
		'}',
		'',
	].join('\r\n')
}

function windowsUser(env: NodeJS.ProcessEnv = process.env) {
	const name = env.USERNAME || userInfo().username
	return env.USERDOMAIN ? `${env.USERDOMAIN}\\${name}` : name
}

/** The task definition: at this user's logon, no admin rights, no time limit. */
export function scheduledTaskXml(input: {
	ecid: string
	scriptPath: string
	workingDir: string
	user?: string
}) {
	const user = xml(input.user ?? windowsUser())
	return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
	<RegistrationInfo>
		<Description>Kody execution context ${xml(input.ecid)}. Written by kody daemon install; remove with kody daemon uninstall.</Description>
		<URI>${xml(scheduledTaskName(input.ecid))}</URI>
	</RegistrationInfo>
	<Triggers>
		<LogonTrigger>
			<Enabled>true</Enabled>
			<UserId>${user}</UserId>
		</LogonTrigger>
	</Triggers>
	<Principals>
		<Principal id="Author">
			<UserId>${user}</UserId>
			<LogonType>InteractiveToken</LogonType>
			<RunLevel>LeastPrivilege</RunLevel>
		</Principal>
	</Principals>
	<Settings>
		<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
		<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
		<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
		<AllowHardTerminate>true</AllowHardTerminate>
		<StartWhenAvailable>true</StartWhenAvailable>
		<RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
		<IdleSettings>
			<StopOnIdleEnd>false</StopOnIdleEnd>
			<RestartOnIdle>false</RestartOnIdle>
		</IdleSettings>
		<AllowStartOnDemand>true</AllowStartOnDemand>
		<Enabled>true</Enabled>
		<Hidden>false</Hidden>
		<RunOnlyIfIdle>false</RunOnlyIfIdle>
		<WakeToRun>false</WakeToRun>
		<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
		<Priority>7</Priority>
		<RestartOnFailure>
			<Interval>PT1M</Interval>
			<Count>3</Count>
		</RestartOnFailure>
	</Settings>
	<Actions Context="Author">
		<Exec>
			<Command>powershell.exe</Command>
			<Arguments>-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File &quot;${xml(input.scriptPath)}&quot;</Arguments>
			<WorkingDirectory>${xml(input.workingDir)}</WorkingDirectory>
		</Exec>
	</Actions>
</Task>
`
}

export function unitFor(input: UnitInput) {
	if (input.paths.manager === 'taskscheduler') return taskSchedulerScript(input)
	return input.paths.manager === 'systemd'
		? systemdUnit(input)
		: launchdPlist(input)
}

/** Program paths a unit file starts, so status can tell they still exist. */
export function programInUnit(text: string, manager: ServiceManager) {
	if (manager === 'taskscheduler') {
		const line = text.split(/\r?\n/).find((l) => /^\s*& '/.test(l))
		const quoted = [...(line ?? '').matchAll(/'((?:[^']|'')*)'/g)].map(
			(match) => match[1]!.replace(/''/g, "'"),
		)
		return { node: quoted[0] ?? null, entry: quoted[1] ?? null }
	}
	if (manager === 'systemd') {
		const line = text.split('\n').find((l) => l.startsWith('ExecStart='))
		const quoted = [...(line ?? '').matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(
			(match) => match[1]!.replace(/\\(.)/g, '$1').replace(/%%/g, '%'),
		)
		return { node: quoted[0] ?? null, entry: quoted[1] ?? null }
	}
	const args = text.match(
		/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/,
	)
	const values = [
		...(args?.[1] ?? '').matchAll(/<string>([^<]*)<\/string>/g),
	].map((match) =>
		match[1]!
			.replace(/&quot;/g, '"')
			.replace(/&gt;/g, '>')
			.replace(/&lt;/g, '<')
			.replace(/&amp;/g, '&'),
	)
	return { node: values[0] ?? null, entry: values[1] ?? null }
}

/** The service's program is gone (say, after a Node.js upgrade): the problem to report. */
export function missingProgram(
	unitText: string,
	manager: ServiceManager,
	exists: (path: string) => boolean = existsSync,
): ServiceProblem | null {
	const program = programInUnit(unitText, manager)
	const missing = [program.node, program.entry].filter(
		(path) => !path || !exists(path),
	)
	if (missing.length === 0) return null
	return {
		code: 'program-missing',
		message: `The service starts a program that no longer exists (${missing.join(', ') || 'unreadable unit'}), for example because ${nodeUpgradeHint}. It cannot start again until the service file is rewritten.`,
		fix: 'kody daemon install',
	}
}

/** The node launchd loaded for the job (it keeps that until bootout), if shown. */
function launchdLoadedNode(printed: string) {
	const args = /\barguments = \{\s*\n\s*([^\n]+)/.exec(printed)?.[1]?.trim()
	return args || /\bprogram = ([^\n]+)/.exec(printed)?.[1]?.trim() || null
}

export type CommandRunner = (
	command: string,
	args: Array<string>,
) => { ok: boolean; stdout: string; stderr: string }

export const runCommand: CommandRunner = (command, args) => {
	try {
		const stdout = execFileSync(command, args, {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
			timeout: 30_000,
			windowsHide: true,
		})
		return { ok: true, stdout, stderr: '' }
	} catch (error) {
		const failed = error as {
			stdout?: string
			stderr?: string
			message?: string
		}
		return {
			ok: false,
			stdout: String(failed.stdout ?? ''),
			stderr: String(failed.stderr ?? failed.message ?? ''),
		}
	}
}

function uid() {
	return process.getuid?.() ?? userInfo().uid
}

function launchdTarget(ecid: string) {
	return `gui/${uid()}/${launchdLabel(ecid)}`
}

export type ServiceRuntimeState = {
	pid: number
	version: string
	service: ServiceManager | null
	startedAt: string
	/** Rewritten every 30s while the daemon runs (`kody daemon health`). */
	connection?: ConnectionState
}

type StoppedState = { reason: string; at: string }

function readJson<T>(path: string): T | null {
	try {
		return JSON.parse(readFileSync(path, 'utf8')) as T
	} catch {
		return null
	}
}

export function writeJson(path: string, value: unknown) {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
	// Renamed into place, so a reader never sees a half-written file.
	const temp = `${path}.${process.pid}.tmp`
	writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
	try {
		renameSync(temp, path)
	} catch {
		// Windows refuses to replace a file another process has open.
		rmSync(temp, { force: true })
		writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
	}
}

export type ServiceProblem = {
	code:
		| 'unsupported-platform'
		| 'running-as-root'
		| 'not-installed'
		| 'context-missing'
		| 'context-stopped'
		| 'unit-outdated'
		| 'program-missing'
		| 'ephemeral-program'
		| 'user-manager-unavailable'
		| 'linger-disabled'
		| 'linger-unknown'
		| 'not-enabled'
		| 'not-loaded'
		| 'not-running'
		| 'restart-pending'
		| 'key-needs-passphrase'
		| 'unit-reload-pending'
		| 'node-unsupported'
		| 'auto-update-failed'
	message: string
	fix: string | null
}

export type ServiceStatus = {
	supported: boolean
	manager: ServiceManager | null
	ecid: string | null
	installed: boolean
	enabled: boolean | null
	running: boolean
	pid: number | null
	runningVersion: string | null
	cliVersion: string
	unitPath: string | null
	logPath: string | null
	stopped: StoppedState | null
	/** Not running because `kody daemon stop` asked (not a crash). */
	stopRequested: { at: string } | null
	problems: Array<ServiceProblem>
}

function lingerCommand(user = userInfo().username) {
	return `sudo loginctl enable-linger ${user}`
}

function powershell(run: CommandRunner, script: string) {
	return run('powershell.exe', [
		'-NoProfile',
		'-NonInteractive',
		'-Command',
		script,
	])
}

/** Ready, Running, Disabled, Queued, or Unknown; null when the task is gone. */
function scheduledTaskState(ecid: string, run: CommandRunner) {
	const name = serviceName(ecid)
	const shown = powershell(
		run,
		`$task = Get-ScheduledTask -TaskPath '\\Kody\\' -TaskName '${name}' -ErrorAction SilentlyContinue; if ($task) { $task.State.ToString() } else { 'Missing' }`,
	)
	const state = shown.stdout.trim()
	return { reachable: shown.ok, state: state === 'Missing' ? null : state }
}

/**
 * Ends the task's launcher, then the daemon and its workerd children (Windows
 * has no process groups to signal, so walk the tree).
 */
function endScheduledTask(ecid: string, statePath: string, run: CommandRunner) {
	run('schtasks.exe', ['/End', '/TN', scheduledTaskName(ecid)])
	const runtime = readJson<ServiceRuntimeState>(statePath)
	if (!runtime?.pid || runtime.service !== 'taskscheduler') return
	// daemon.json outlives a hard crash and Windows reuses PIDs quickly: only
	// kill a process that is still this context's daemon.
	const commandLine = windowsCommandLine(runtime.pid)
	if (commandLine?.includes('daemon') && commandLine.includes(ecid))
		killProcessTree(runtime.pid, 'win32')
}

function managerState(input: {
	manager: ServiceManager
	ecid: string
	run: CommandRunner
}) {
	if (input.manager === 'taskscheduler') {
		const { reachable, state } = scheduledTaskState(input.ecid, input.run)
		return {
			reachable,
			enabled: state !== null && state !== 'Disabled',
			running: state === 'Running',
			pid: null,
		}
	}
	if (input.manager === 'systemd') {
		const unit = `${serviceName(input.ecid)}.service`
		const shown = input.run('systemctl', [
			'--user',
			'show',
			unit,
			'--property=ActiveState,UnitFileState,MainPID',
		])
		const props = Object.fromEntries(
			shown.stdout
				.split('\n')
				.filter(Boolean)
				.map((line) => [
					line.slice(0, line.indexOf('=')),
					line.slice(line.indexOf('=') + 1),
				]),
		)
		const pid = Number(props.MainPID)
		return {
			reachable: shown.ok,
			enabled: props.UnitFileState === 'enabled',
			running:
				props.ActiveState === 'active' || props.ActiveState === 'activating',
			pid: Number.isInteger(pid) && pid > 0 ? pid : null,
		}
	}
	const printed = input.run('launchctl', ['print', launchdTarget(input.ecid)])
	const disabled = input.run('launchctl', ['print-disabled', `gui/${uid()}`])
	const reachable = printed.ok || disabled.ok
	const pid = Number(printed.stdout.match(/\bpid = (\d+)/)?.[1])
	const isDisabled = new RegExp(
		`"${launchdLabel(input.ecid).replace(/\./g, '\\.')}" => (true|disabled)`,
	).test(disabled.stdout)
	return {
		reachable,
		loaded: printed.ok,
		enabled: disabled.ok ? !isDisabled : printed.ok ? true : null,
		running: printed.ok && /\bstate = running\b/.test(printed.stdout),
		pid: printed.ok && Number.isInteger(pid) && pid > 0 ? pid : null,
		loadedNode: printed.ok ? launchdLoadedNode(printed.stdout) : null,
	}
}

/** Everything `kody daemon status` reports, each problem with its fix. */
export function serviceStatus(input: {
	apiUrl: string
	ecid: string | null
	contextName?: string
	cliVersion: string
	expectedUnit?: string | null
	/** Service env keys the outdated check ignores (`kody daemon env`, hand-added). */
	ignoreEnvKeys?: Array<string>
	keyWrap?: 'keyring' | 'passphrase' | 'file' | null
	run?: CommandRunner
	platform?: NodeJS.Platform
	isRoot?: boolean
	fileExists?: (path: string) => boolean
	readText?: (path: string) => string | null
	/** Where temporary directories live; null skips that check (tests). */
	tmpDir?: string | null
}): ServiceStatus {
	const run = input.run ?? runCommand
	const exists = input.fileExists ?? existsSync
	const readText =
		input.readText ??
		((path: string) => {
			try {
				return readFileSync(path, 'utf8')
			} catch {
				return null
			}
		})
	const manager = serviceManagerFor(input.platform)
	const base: ServiceStatus = {
		supported: manager !== null,
		manager,
		ecid: input.ecid,
		installed: false,
		enabled: null,
		running: false,
		pid: null,
		runningVersion: null,
		cliVersion: input.cliVersion,
		unitPath: null,
		logPath: null,
		stopped: null,
		stopRequested: null,
		problems: [],
	}
	if (!manager) {
		base.problems.push({
			code: 'unsupported-platform',
			message: unsupportedPlatformMessage,
			fix: 'kody daemon',
		})
		return base
	}
	if (input.isRoot ?? uid() === 0) {
		base.problems.push({
			code: 'running-as-root',
			message:
				'You are running kody as root. Install the service as the user whose account should run the code, not root.',
			fix: null,
		})
	}
	if (!input.ecid) {
		base.problems.push({
			code: 'context-missing',
			message: 'This machine has no registered execution context.',
			fix: 'kody connect --name <name>',
		})
		return base
	}
	const paths = servicePaths({
		apiUrl: input.apiUrl,
		ecid: input.ecid,
		manager,
	})
	base.unitPath = paths.unitPath
	base.logPath = paths.logPath
	base.stopped = readJson<StoppedState>(paths.stoppedPath)
	const unitText = readText(paths.unitPath)
	base.installed = unitText !== null
	if (base.stopped) {
		base.problems.push({
			code: 'context-stopped',
			message: `The daemon stopped for good: ${base.stopped.reason} (${base.stopped.at}). Kody will not accept this machine key again.`,
			fix: 'kody daemon uninstall, then kody connect --name <name>',
		})
	}
	if (input.keyWrap === 'passphrase') {
		base.problems.push({
			code: 'key-needs-passphrase',
			message:
				'This context key is protected by a passphrase, which a background service cannot type. Switch it to a file key (600 permissions) for the service.',
			fix: 'kody daemon install --key-storage file',
		})
	}
	if (!base.installed) {
		base.problems.push({
			code: 'not-installed',
			message:
				'The background service is not installed, so the daemon stops with your terminal and does not start after a reboot.',
			fix: 'kody daemon install',
		})
		return base
	}
	const program = programInUnit(unitText!, manager)
	const missing = missingProgram(unitText!, manager, exists)
	if (missing) base.problems.push(missing)
	const ephemeral = program.entry
		? ephemeralRuntimeReason(program.entry, input.tmpDir)
		: null
	if (ephemeral) {
		base.problems.push({
			code: 'ephemeral-program',
			message: `The service starts kody from ${ephemeral}, which does not survive.`,
			fix: 'npm install -g @kodycodes/cli && kody daemon install',
		})
	}
	const ignoreEnvKeys = input.ignoreEnvKeys ?? []
	if (
		input.expectedUnit &&
		(unitText === null ||
			unitWithoutEnv(input.expectedUnit, ignoreEnvKeys) !==
				unitWithoutEnv(unitText, ignoreEnvKeys))
	) {
		base.problems.push({
			code: 'unit-outdated',
			message: `The service file differs from what this kody ${input.cliVersion} writes.`,
			fix: 'kody daemon install',
		})
	}
	const state = managerState({ manager, ecid: input.ecid, run })
	if (
		'loadedNode' in state &&
		state.loadedNode &&
		program.node &&
		state.loadedNode !== program.node
	) {
		base.problems.push({
			code: 'unit-reload-pending',
			message: `launchd still has the old service definition loaded (it starts ${state.loadedNode}), so a crash or restart starts that until the next login.`,
			fix: 'kody daemon install',
		})
	}
	if (manager === 'taskscheduler' && !state.reachable) {
		base.problems.push({
			code: 'user-manager-unavailable',
			message:
				'Could not read the scheduled task (Get-ScheduledTask failed in Windows PowerShell).',
			fix: `schtasks /Query /TN ${scheduledTaskName(input.ecid)}`,
		})
	}
	if (manager === 'systemd') {
		if (!state.reachable) {
			base.problems.push({
				code: 'user-manager-unavailable',
				message:
					'systemctl --user is not reachable. The service needs a systemd user manager (log in once as this user, or enable lingering).',
				fix: lingerCommand(),
			})
		}
		const linger = run('loginctl', [
			'show-user',
			userInfo().username,
			'--property=Linger',
			'--value',
		])
		const value = linger.stdout.trim()
		if (value === 'no') {
			base.problems.push({
				code: 'linger-disabled',
				message:
					'Lingering is off: the daemon stops when you log out and does not start at boot until you log in. An administrator can turn it on (do not run kody itself with sudo).',
				fix: lingerCommand(),
			})
		} else if (value !== 'yes') {
			base.problems.push({
				code: 'linger-unknown',
				message: 'Could not read whether lingering is on (loginctl failed).',
				fix: `loginctl show-user ${userInfo().username} --property=Linger`,
			})
		}
	}
	if (manager === 'launchd' && !state.reachable) {
		base.problems.push({
			code: 'user-manager-unavailable',
			message:
				'launchd GUI session is not reachable (for example over SSH with nobody logged in at the Mac). The service starts at the next login.',
			fix: 'kody daemon install (from a logged-in Mac session)',
		})
	}
	base.enabled = state.enabled
	base.running = state.running
	base.pid = state.pid
	if (state.enabled === false && !base.stopped) {
		base.problems.push({
			code: 'not-enabled',
			message:
				'The service is installed but not enabled, so it will not start at boot or login.',
			fix: 'kody daemon install',
		})
	}
	if (
		'loaded' in state &&
		state.reachable &&
		!state.loaded &&
		state.enabled === true &&
		!base.stopped
	) {
		base.problems.push({
			code: 'not-loaded',
			message: 'The service is installed but not loaded in launchd.',
			fix: 'kody daemon restart (or kody daemon install)',
		})
	}
	if (!state.running && !base.stopped) {
		base.stopRequested = readJson<{ at: string }>(paths.stopRequestedPath)
	}
	if (
		!state.running &&
		!base.stopped &&
		!base.stopRequested &&
		!(manager === 'launchd' && !state.reachable)
	) {
		base.problems.push({
			code: 'not-running',
			message: 'The service is not running.',
			fix: 'kody daemon restart (and kody daemon logs to see why it stopped)',
		})
	}
	const runtime = readJson<ServiceRuntimeState>(paths.statePath)
	if (
		state.running &&
		runtime &&
		(state.pid === null || runtime.pid === state.pid)
	) {
		base.runningVersion = runtime.version
		// Auto-update may run a newer version than the installed CLI: that is fine.
		if (compareVersions(runtime.version, input.cliVersion) < 0) {
			base.problems.push({
				code: 'restart-pending',
				message: `The service runs kody ${runtime.version}; this CLI is ${input.cliVersion}.`,
				fix: 'kody daemon install',
			})
		}
	}
	return base
}

export function formatServiceStatus(
	status: ServiceStatus,
	contextName?: string,
) {
	const lines = [
		`Kody daemon service${contextName ? ` for ${contextName}` : ''}${status.ecid ? ` (${status.ecid})` : ''}`,
	]
	if (status.supported) {
		lines.push(
			`  Status: ${
				!status.installed
					? 'not installed'
					: status.running
						? `running${status.pid ? ` (pid ${status.pid})` : ''}${status.runningVersion ? `, kody ${status.runningVersion}` : ''}`
						: status.stopped
							? 'stopped for good'
							: status.stopRequested
								? `stopped (kody daemon stop, ${status.stopRequested.at}); start it with: kody daemon start`
								: status.problems.some((p) => p.code === 'not-loaded')
									? 'not loaded in launchd'
									: 'not running (crashed or failed to start)'
			}`,
		)
		if (status.installed) {
			lines.push(
				`  Manager: ${status.manager}${status.enabled ? ', starts at boot/login' : ''}`,
			)
		}
		if (status.unitPath && status.installed)
			lines.push(`  Unit: ${status.unitPath}`)
		if (status.logPath && status.installed)
			lines.push(`  Logs: ${status.logPath} (kody daemon logs)`)
	}
	if (status.problems.length === 0) lines.push('  No problems found.')
	for (const problem of status.problems) {
		lines.push(`  [${problem.code}] ${problem.message}`)
		if (problem.fix) lines.push(`    Fix: ${problem.fix}`)
	}
	return lines.join('\n')
}

const launchdUnloadPollMs = 200
const launchdUnloadMaxAttempts = 150
const launchdBootstrapRetryDelaysMs = [100, 200, 400, 800, 1000]

function isTransientLaunchdBootstrapError(stderr: string) {
	return /(?:operation )?(?:already|now) in progress|\b5:\s*Input\/output error\b|\b(?:36|37):\s/i.test(
		stderr,
	)
}

function isNoGuiSessionError(stderr: string) {
	return /domain does not support|could not find domain|no such process|\b125:/i.test(
		stderr,
	)
}

async function waitForLaunchdUnload(
	run: CommandRunner,
	target: string,
	delay: (ms: number) => Promise<void>,
) {
	for (let attempt = 0; attempt < launchdUnloadMaxAttempts; attempt++) {
		if (!run('launchctl', ['print', target]).ok) return true
		await delay(launchdUnloadPollMs)
	}
	return !run('launchctl', ['print', target]).ok
}

async function bootstrapLaunchd(input: {
	run: CommandRunner
	domain: string
	unitPath: string
	delay: (ms: number) => Promise<void>
}) {
	let result = input.run('launchctl', [
		'bootstrap',
		input.domain,
		input.unitPath,
	])
	for (const delayMs of launchdBootstrapRetryDelaysMs) {
		if (result.ok || !isTransientLaunchdBootstrapError(result.stderr)) break
		await input.delay(delayMs)
		result = input.run('launchctl', ['bootstrap', input.domain, input.unitPath])
	}
	return result
}

async function launchdKickstartOrBootstrap(input: {
	ecid: string
	unitPath?: string
	kill: boolean
	run: CommandRunner
	delay: (ms: number) => Promise<void>
}) {
	const target = launchdTarget(input.ecid)
	const kickstartArgs = input.kill
		? ['kickstart', '-k', target]
		: ['kickstart', target]
	const kickstarted = input.run('launchctl', kickstartArgs)
	if (kickstarted.ok || !input.unitPath) return kickstarted
	const printed = input.run('launchctl', ['print', target])
	if (printed.ok) return kickstarted
	input.run('launchctl', ['enable', target])
	return await bootstrapLaunchd({
		run: input.run,
		domain: `gui/${uid()}`,
		unitPath: input.unitPath,
		delay: input.delay,
	})
}

export type InstallResult = {
	changed: boolean
	restarted: boolean
	/** A start or restart was issued, so a new daemon process should report in. */
	launched: boolean
	/** launchd rejected bootstrap, so the service did not start. */
	failed?: boolean
	warnings: Array<string>
}

/** Ensures the unit is installed and starts it if needed. Reinstallation repairs it. */
export async function installService(input: {
	unit: string
	paths: ServicePaths
	ecid: string
	restart: boolean
	run?: CommandRunner
	delay?: (ms: number) => Promise<void>
}): Promise<InstallResult> {
	const run = input.run ?? runCommand
	const delay = input.delay ?? ((ms: number) => sleep(ms))
	const warnings: Array<string> = []
	let previous: string | null = null
	try {
		previous = readFileSync(input.paths.unitPath, 'utf8')
	} catch {}
	const changed = previous !== input.unit
	mkdirSync(dirname(input.paths.unitPath), { recursive: true })
	mkdirSync(input.paths.workingDir, { recursive: true, mode: 0o700 })
	if (changed) writeFileSync(input.paths.unitPath, input.unit, { mode: 0o644 })
	rmSync(input.paths.stoppedPath, { force: true })
	rmSync(input.paths.stopRequestedPath, { force: true })
	const must = (command: string, args: Array<string>, what: string) => {
		const result = run(command, args)
		if (!result.ok) {
			throw new Error(
				`Could not ${what}: ${command} ${args.join(' ')} failed. ${result.stderr.trim()}`,
			)
		}
		return result
	}
	if (input.paths.manager === 'systemd') {
		const unit = `${serviceName(input.ecid)}.service`
		must('systemctl', ['--user', 'daemon-reload'], 'reload systemd')
		must('systemctl', ['--user', 'enable', unit], 'enable the service')
		run('systemctl', ['--user', 'reset-failed', unit])
		const active =
			run('systemctl', ['--user', 'is-active', unit]).stdout.trim() === 'active'
		if (!active)
			must('systemctl', ['--user', 'start', unit], 'start the service')
		else if (changed || input.restart)
			must('systemctl', ['--user', 'restart', unit], 'restart the service')
		return {
			changed,
			restarted: active && (changed || input.restart),
			launched: !active || changed || input.restart,
			warnings,
		}
	}
	if (input.paths.manager === 'taskscheduler') {
		const name = scheduledTaskName(input.ecid)
		const definition = scheduledTaskXml({
			ecid: input.ecid,
			scriptPath: input.paths.unitPath,
			workingDir: input.paths.workingDir,
		})
		const xmlPath = input.paths.unitPath.replace(/\.ps1$/, '.xml')
		// schtasks reads the definition as UTF-16 (with a byte order mark).
		writeFileSync(xmlPath, Buffer.from(`\ufeff${definition}`, 'utf16le'))
		must(
			'schtasks.exe',
			['/Create', '/TN', name, '/XML', xmlPath, '/F'],
			'register the scheduled task',
		)
		rmSync(xmlPath, { force: true })
		const running = scheduledTaskState(input.ecid, run).state === 'Running'
		if (running && (changed || input.restart)) {
			endScheduledTask(input.ecid, input.paths.statePath, run)
		}
		if (!running || changed || input.restart)
			must('schtasks.exe', ['/Run', '/TN', name], 'start the scheduled task')
		return {
			changed,
			restarted: running && (changed || input.restart),
			launched: !running || changed || input.restart,
			warnings,
		}
	}
	const target = launchdTarget(input.ecid)
	const printed = run('launchctl', ['print', target])
	const loaded = printed.ok
	run('launchctl', ['enable', target])
	// launchd keeps the definition it loaded, even after the file changes.
	const loadedNode = loaded ? launchdLoadedNode(printed.stdout) : null
	const stale =
		loadedNode !== null &&
		loadedNode !== programInUnit(input.unit, 'launchd').node
	if (loaded && !changed && !stale) {
		const running = /\bstate = running\b/.test(printed.stdout)
		if (input.restart)
			must('launchctl', ['kickstart', '-k', target], 'restart the service')
		else if (!running)
			must('launchctl', ['kickstart', target], 'start the service')
		return {
			changed,
			restarted: running && input.restart,
			launched: !running || input.restart,
			warnings,
		}
	}
	const domain = `gui/${uid()}`
	if (loaded) {
		run('launchctl', ['bootout', target])
		await waitForLaunchdUnload(run, target, delay)
	}
	const booted = await bootstrapLaunchd({
		run,
		domain,
		unitPath: input.paths.unitPath,
		delay,
	})
	if (!booted.ok) {
		const detail = booted.stderr.trim() || 'unknown error'
		const noGuiSession =
			!loaded &&
			(isNoGuiSessionError(booted.stderr) ||
				!run('launchctl', ['print', domain]).ok)
		warnings.push(
			noGuiSession
				? `launchctl bootstrap failed (${detail}). Over SSH with nobody logged in at the Mac, the service starts at the next login (or run \`kody daemon install\` from a logged-in session).`
				: `launchctl bootstrap failed (${detail}). The service was not loaded or started. Run \`kody daemon install\` to retry.`,
		)
		return {
			changed: changed || stale,
			restarted: false,
			launched: false,
			failed: true,
			warnings,
		}
	}
	return {
		changed: changed || stale,
		restarted: loaded,
		launched: true,
		warnings,
	}
}

export async function restartService(input: {
	manager: ServiceManager
	ecid: string
	statePath?: string
	unitPath?: string
	run?: CommandRunner
	delay?: (ms: number) => Promise<void>
}) {
	const run = input.run ?? runCommand
	const delay = input.delay ?? ((ms: number) => sleep(ms))
	if (input.manager === 'taskscheduler') {
		if (input.statePath) endScheduledTask(input.ecid, input.statePath, run)
		const started = run('schtasks.exe', [
			'/Run',
			'/TN',
			scheduledTaskName(input.ecid),
		])
		if (!started.ok)
			throw new Error(`Could not restart the service: ${started.stderr.trim()}`)
		return
	}
	const result =
		input.manager === 'systemd'
			? (run('systemctl', [
					'--user',
					'reset-failed',
					`${serviceName(input.ecid)}.service`,
				]),
				run('systemctl', [
					'--user',
					'restart',
					`${serviceName(input.ecid)}.service`,
				]))
			: await launchdKickstartOrBootstrap({
					ecid: input.ecid,
					...(input.unitPath ? { unitPath: input.unitPath } : {}),
					kill: true,
					run,
					delay,
				})
	if (!result.ok)
		throw new Error(`Could not restart the service: ${result.stderr.trim()}`)
}

export async function startService(input: {
	manager: ServiceManager
	ecid: string
	unitPath?: string
	run?: CommandRunner
	delay?: (ms: number) => Promise<void>
}) {
	const run = input.run ?? runCommand
	const delay = input.delay ?? ((ms: number) => sleep(ms))
	const unit = `${serviceName(input.ecid)}.service`
	if (input.manager === 'taskscheduler') {
		const name = scheduledTaskName(input.ecid)
		run('schtasks.exe', ['/Change', '/TN', name, '/ENABLE'])
		const started = run('schtasks.exe', ['/Run', '/TN', name])
		if (!started.ok)
			throw new Error(`Could not start the service: ${started.stderr.trim()}`)
		return
	}
	const result =
		input.manager === 'systemd'
			? (run('systemctl', ['--user', 'reset-failed', unit]),
				run('systemctl', ['--user', 'start', unit]))
			: (run('launchctl', ['enable', launchdTarget(input.ecid)]),
				await launchdKickstartOrBootstrap({
					ecid: input.ecid,
					...(input.unitPath ? { unitPath: input.unitPath } : {}),
					kill: false,
					run,
					delay,
				}))
	if (!result.ok)
		throw new Error(`Could not start the service: ${result.stderr.trim()}`)
}

/** Stops the service until started again or the next login or boot. On Unix the daemon drains on SIGTERM. */
export function stopService(input: {
	manager: ServiceManager
	ecid: string
	/** The daemon state, so Task Scheduler can end the daemon's process tree. */
	statePath?: string
	run?: CommandRunner
}) {
	const run = input.run ?? runCommand
	if (input.manager === 'taskscheduler') {
		// Windows cannot deliver SIGTERM to another process: end the tree.
		if (input.statePath) endScheduledTask(input.ecid, input.statePath, run)
		else run('schtasks.exe', ['/End', '/TN', scheduledTaskName(input.ecid)])
		return
	}
	const result =
		input.manager === 'systemd'
			? run('systemctl', [
					'--user',
					'stop',
					`${serviceName(input.ecid)}.service`,
				])
			: run('launchctl', ['kill', 'SIGTERM', launchdTarget(input.ecid)])
	if (!result.ok)
		throw new Error(`Could not stop the service: ${result.stderr.trim()}`)
}

export function uninstallService(input: {
	paths: ServicePaths
	ecid: string
	run?: CommandRunner
}) {
	const run = input.run ?? runCommand
	if (input.paths.manager === 'systemd') {
		const unit = `${serviceName(input.ecid)}.service`
		run('systemctl', ['--user', 'disable', '--now', unit])
		rmSync(input.paths.unitPath, { force: true })
		run('systemctl', ['--user', 'daemon-reload'])
		run('systemctl', ['--user', 'reset-failed', unit])
	} else if (input.paths.manager === 'taskscheduler') {
		endScheduledTask(input.ecid, input.paths.statePath, run)
		run('schtasks.exe', ['/Delete', '/TN', scheduledTaskName(input.ecid), '/F'])
		rmSync(input.paths.unitPath, { force: true })
	} else {
		run('launchctl', ['bootout', launchdTarget(input.ecid)])
		rmSync(input.paths.unitPath, { force: true })
	}
}

/**
 * Called by a service daemon Kody refused for good: keep it from starting at
 * the next boot or login. The exit code already stops the immediate restart.
 */
export function disableOwnService(input: {
	manager: ServiceManager
	ecid: string
	run?: CommandRunner
}) {
	const run = input.run ?? runCommand
	if (input.manager === 'systemd') {
		run('systemctl', [
			'--user',
			'disable',
			`${serviceName(input.ecid)}.service`,
		])
	} else if (input.manager === 'taskscheduler') {
		run('schtasks.exe', [
			'/Change',
			'/TN',
			scheduledTaskName(input.ecid),
			'/DISABLE',
		])
	} else {
		run('launchctl', ['disable', launchdTarget(input.ecid)])
	}
}

/** Keeps the service log bounded: copy-truncate, since the manager holds it open. */
export function rotateLog(path: string, maxBytes = 10 * 1024 * 1024) {
	try {
		const text = readFileSync(path)
		if (text.byteLength <= maxBytes) return
		writeFileSync(`${path}.1`, text, { mode: 0o600 })
		writeFileSync(path, '', { mode: 0o600 })
	} catch {}
}
