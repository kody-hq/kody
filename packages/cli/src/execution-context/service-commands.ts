import {
	autoUpdateSetting,
	cliStoreDir,
	compareVersions,
	readCurrent,
	isSourceBuild,
	readUpdateState,
	sourceBuildLine,
} from './auto-update.js'
import { readLocalPolicy, setLocalAutoUpdateEnabled } from './fs-access.js'
import { killProcessTree } from '../process-tree.js'
import { describeHolder, lockPathFor, runnerLockHolder } from './runner-lock.js'
import { daemonHealth } from './health.js'
import { clearPackageGraphCache } from './package-graph-cache.js'
import { spawn, spawnSync } from 'node:child_process'
import {
	existsSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import {
	contextDir,
	contextsDir,
	fileWrappingKey,
	loadContext,
	readStoredContext,
	renameStoredContext,
	rewrapContextKey,
	storedKeyWrap,
	wrappingKeyForStoredContext,
	type WrappingKeySource,
} from './keystore.js'
import {
	type CommandRunner,
	type DaemonProgram,
	type ServiceManager,
	type ServiceRuntimeState,
	currentProgram,
	ephemeralRuntimeReason,
	missingProgram,
	programInUnit,
	formatServiceStatus,
	installService,
	isContextGoneForGood,
	markContextGoneForGood,
	npxRefusal,
	restartService,
	runCommand,
	startService,
	stopService,
	serviceManagerFor,
	servicePaths,
	serviceStatus,
	uninstallService,
	writeJson,
	unitFor,
	unsupportedPlatformMessage,
} from './service.js'
import {
	handAddedWarning,
	looksSecret,
	readServiceEnvSync,
	saveServiceEnvAssignments,
	serviceEnvPlan,
	updateServiceEnv,
} from './service-env.js'
import { validateServiceEnvKey } from './service-env-keys.js'
import { nodeVersionOf, stableNodePath, workingNodePath } from './node-path.js'
import { unsupportedNodeMessage } from '../node-engine.js'

export type ServiceCommandEnv = {
	apiUrl: string
	clientVersion: string
	write: (text: string) => void
	json?: boolean
	yes?: boolean
	/** Asks a yes/no question. Absent when stdin is not a terminal. */
	confirm?: ((question: string, defaultYes: boolean) => Promise<boolean>) | null
	run?: CommandRunner
	platform?: NodeJS.Platform
	isRoot?: boolean
	entryPath?: string
	nodePath?: string
	/** Temporary directory root; null skips that check (tests). */
	tmpDir?: string | null
	/** How long install waits for the service to report it is up. */
	startupWaitMs?: number
	delay?: (ms: number) => Promise<void>
}

export function terminalConfirm() {
	if (!process.stdin.isTTY || !process.stdout.isTTY) return null
	return async (question: string, defaultYes: boolean) => {
		const rl = createInterface({
			input: process.stdin,
			output: process.stdout,
		})
		try {
			const answer = await new Promise<string>((resolve) =>
				rl.question(`${question} ${defaultYes ? '[Y/n]' : '[y/N]'} `, (line) =>
					resolve(line.trim().toLowerCase()),
				),
			)
			if (!answer) return defaultYes
			return answer === 'y' || answer === 'yes'
		} finally {
			rl.close()
		}
	}
}

export function storedContextIds(apiUrl: string) {
	try {
		return readdirSync(contextsDir(apiUrl))
			.filter((entry) => entry.startsWith('ec_'))
			.sort()
	} catch {
		return []
	}
}

/** Stored contexts Kody has not refused for good (revoked or deleted). */
export function liveStoredContextIds(apiUrl: string) {
	return storedContextIds(apiUrl).filter(
		(id) => !isContextGoneForGood(apiUrl, id),
	)
}

/**
 * `--context` (id or local name), else the context on this machine. A name or
 * the default picks a live context over one Kody revoked or deleted. For
 * duplicate names, prefer the latest registration among those candidates.
 */
export function localContextId(apiUrl: string, ref?: string) {
	const ids = storedContextIds(apiUrl)
	const live = liveStoredContextIds(apiUrl)
	if (!ref) return live[0] ?? ids[0] ?? null
	if (ids.includes(ref)) return ref
	const named = (list: Array<string>) => {
		let match: { id: string; registeredAt: number } | undefined
		for (const id of list) {
			const context = readStoredContext(apiUrl, id)
			if (context?.name !== ref) continue
			const registeredAt = context.registeredAt ?? 0
			if (!match || registeredAt > match.registeredAt)
				match = { id, registeredAt }
		}
		return match?.id
	}
	return named(live) ?? named(ids) ?? null
}

/**
 * Deletes a context's local state (key, metadata, logs) and its service. Only
 * for a context Kody refused for good: its key can never connect again.
 */
function forgetLocalContext(env: ServiceCommandEnv, ecid: string) {
	const manager = serviceManagerFor(env.platform)
	if (manager) {
		const paths = servicePaths({ apiUrl: env.apiUrl, ecid, manager })
		if (existsSync(paths.unitPath)) {
			uninstallService({ paths, ecid, ...(env.run ? { run: env.run } : {}) })
		}
	}
	rmSync(contextDir(env.apiUrl, ecid), { recursive: true, force: true })
	clearPackageGraphCache()
}

/**
 * After registering `name` again: forget the other local contexts with that
 * name in that org that Kody refused for good. `live` (the org's live
 * contexts by id with their names, when the list could be read) also catches
 * ones revoked while no daemon ran to mark them, and a context renamed in Kody
 * is kept under its new name so the name points at the new registration.
 */
export function forgetGoneContextsNamed(
	env: ServiceCommandEnv,
	input: {
		name: string
		orgSlug: string | null
		credentialAccount?: string
		keep: string
		live: ReadonlyMap<string, string> | null
	},
) {
	const forgotten: Array<string> = []
	for (const ecid of storedContextIds(env.apiUrl)) {
		if (ecid === input.keep) continue
		const stored = readStoredContext(env.apiUrl, ecid)
		if (
			!stored ||
			!input.credentialAccount ||
			stored.credentialAccount !== input.credentialAccount ||
			stored.orgSlug !== input.orgSlug
		)
			continue
		const marked = isContextGoneForGood(env.apiUrl, ecid)
		const liveName = input.live?.get(ecid)
		if (liveName !== undefined && !marked) {
			renameStoredContext(env.apiUrl, ecid, liveName)
			continue
		}
		const replaced =
			stored.name === input.name && (marked || input.live !== null)
		if (!replaced) continue
		forgetLocalContext(env, ecid)
		forgotten.push(ecid)
	}
	return forgotten
}

function program(env: ServiceCommandEnv) {
	const current = currentProgram(env.clientVersion)
	return {
		...current,
		...(env.entryPath ? { entry: env.entryPath } : {}),
		...(env.nodePath ? { node: env.nodePath } : {}),
	}
}

function ephemeral(env: ServiceCommandEnv) {
	return ephemeralRuntimeReason(
		program(env).entry,
		...(env.tmpDir === undefined ? [] : [env.tmpDir]),
	)
}

function isRoot(env: ServiceCommandEnv) {
	return env.isRoot ?? process.getuid?.() === 0
}

function readText(path: string) {
	try {
		return readFileSync(path, 'utf8')
	} catch {
		return null
	}
}

function expectedUnit(
	env: ServiceCommandEnv,
	ecid: string,
	manager: ServiceManager,
	programOverride?: DaemonProgram,
) {
	const paths = servicePaths({ apiUrl: env.apiUrl, ecid, manager })
	const existing = readText(paths.unitPath)
	const context = readStoredContext(env.apiUrl, ecid)
	const envPlan = serviceEnvPlan({
		existing,
		configured: readServiceEnvSync(),
	})
	return {
		paths,
		existing,
		envPlan,
		unit: unitFor({
			...(Object.keys(envPlan.extraEnv).length > 0
				? { extraEnv: envPlan.extraEnv }
				: {}),
			...(envPlan.managedKeys.length > 0
				? { managedEnvKeys: envPlan.managedKeys }
				: {}),
			ecid,
			contextName: context?.name ?? ecid,
			apiUrl: env.apiUrl,
			program: programOverride ?? program(env),
			paths,
			...(env.platform ? { platform: env.platform } : {}),
		}),
	}
}

function runtimeState(path: string) {
	try {
		return JSON.parse(readFileSync(path, 'utf8')) as ServiceRuntimeState
	} catch {
		return null
	}
}

/**
 * Makes sure a background service can unwrap the machine key with nobody
 * there to type a passphrase or unlock a keyring.
 */
async function ensureServiceKey(
	env: ServiceCommandEnv,
	ecid: string,
	keyStorage?: string,
) {
	const wrap = storedKeyWrap(env.apiUrl, ecid)
	if (wrap === 'file') return
	if (wrap === 'passphrase' && keyStorage === 'keyring') {
		throw new Error(
			'A passphrase-protected context cannot run as a service with --key-storage keyring. Re-run with --key-storage file.',
		)
	}
	if (
		keyStorage !== undefined &&
		keyStorage !== 'file' &&
		keyStorage !== 'keyring'
	) {
		throw new Error('--key-storage must be keyring or file.')
	}
	let current: WrappingKeySource
	try {
		current = wrappingKeyForStoredContext({ apiUrl: env.apiUrl, ecid })
		await loadContext({ apiUrl: env.apiUrl, ecid, wrapping: current })
	} catch (error) {
		throw new Error(
			`Could not unlock this machine's execution context key: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	const linux = (env.platform ?? process.platform) === 'linux'
	let toFile = keyStorage === 'file'
	if (!toFile && keyStorage !== 'keyring' && (wrap === 'passphrase' || linux)) {
		const why =
			wrap === 'passphrase'
				? 'This context key is protected by a passphrase, which a background service cannot type.'
				: 'On Linux the login keyring is usually locked until you log in, so after a reboot the service could not unlock its key.'
		const question = `${why}\nStore a separate file key instead (only readable by your user, 600 permissions, in the kody state directory)?`
		// --yes only consents for a passphrase key, which a service cannot use;
		// a working keyring stays unless --key-storage file is passed.
		toFile = env.yes
			? wrap === 'passphrase'
			: env.confirm
				? await env.confirm(question, true)
				: wrap === 'passphrase'
		if (!toFile && wrap === 'passphrase') {
			throw new Error(
				`${why} Re-run with --key-storage file, or keep running \`kody daemon\` in a terminal.`,
			)
		}
		if (!toFile) {
			env.write(
				'Keeping the OS keyring. If the service cannot unlock it after a reboot, run: kody daemon install --key-storage file\n',
			)
		}
	}
	if (!toFile) return
	await rewrapContextKey({
		apiUrl: env.apiUrl,
		ecid,
		from: current,
		to: fileWrappingKey({ apiUrl: env.apiUrl, ecid, create: true }),
	})
	env.write(
		'Moved the context key to a file key (600 permissions) the service can read.\n',
	)
}

export async function installDaemonService(
	env: ServiceCommandEnv,
	input: { ecid: string; keyStorage?: string },
) {
	const manager = serviceManagerFor(env.platform)
	if (!manager) throw new Error(unsupportedPlatformMessage)
	if (isRoot(env)) {
		throw new Error(
			'Refusing to install the kody daemon service as root. Run `kody daemon install` as the user whose account should run the code, without sudo.',
		)
	}
	const how = ephemeral(env)
	if (how) throw new Error(npxRefusal(how))
	if (!readStoredContext(env.apiUrl, input.ecid)) {
		throw new Error(
			`No execution context ${input.ecid} is registered on this machine. Run \`kody connect --name <name>\`.`,
		)
	}
	await ensureServiceKey(env, input.ecid, input.keyStorage)
	const { paths, unit, envPlan } = expectedUnit(env, input.ecid, manager)
	if (envPlan.handAdded.length > 0) {
		env.write(`${handAddedWarning(envPlan.handAdded)}\n`)
	}
	const before = runtimeState(paths.statePath)
	const result = await installService({
		unit,
		paths,
		ecid: input.ecid,
		restart:
			before !== null && compareVersions(before.version, env.clientVersion) < 0,
		...(env.run ? { run: env.run } : {}),
		...(env.delay ? { delay: env.delay } : {}),
	})
	for (const warning of result.warnings) env.write(`${warning}\n`)
	const started = result.failed
		? false
		: await waitForStart(
				env,
				paths.statePath,
				manager,
				result.launched ? before : null,
			)
	const status = serviceStatus({
		apiUrl: env.apiUrl,
		ecid: input.ecid,
		cliVersion: env.clientVersion,
		expectedUnit: unit,
		ignoreEnvKeys: envPlan.ignoreKeys,
		keyWrap: storedKeyWrap(env.apiUrl, input.ecid),
		...(env.run ? { run: env.run } : {}),
		...(env.platform ? { platform: env.platform } : {}),
		isRoot: false,
		...(env.tmpDir === undefined ? {} : { tmpDir: env.tmpDir }),
	})
	const name = readStoredContext(env.apiUrl, input.ecid)?.name
	const restarted = result.restarted && status.running
	env.write(
		`${result.changed ? 'Installed' : 'Checked'} the kody daemon service for ${name ?? input.ecid} (${manager}).${restarted ? ' Restarted it onto this version.' : ''}\n`,
	)
	if (!result.failed && !started) {
		env.write(
			`The service has not reported in yet. Recent log lines (${paths.logPath}):\n${tail(paths.logPath, 15) || '  (empty)'}\n`,
		)
	}
	env.write(`${formatServiceStatus(status, name)}\n`)
	return { ...status, started, ok: !result.failed && started && status.running }
}

export type ServiceProgramRepair =
	| { kind: 'ok' }
	| { kind: 'repaired' }
	| { kind: 'failed'; error: string }

/**
 * Set once this process rewrote its service file: launchd and the Task
 * Scheduler script keep the old program until the next login, so a later
 * restart in this process must not exit either.
 */
let managerHoldsOldProgram = false

/**
 * Called by a service daemon before it exits for its service manager to start
 * it again: when the program the service file starts is gone (say, after a
 * Node.js upgrade), rewrites the file the way `kody daemon install` does onto
 * a node that works, keeping its CLI entry. The manager reads the new file
 * at its next start (login, boot, or `kody daemon install`), so the caller
 * keeps running in place instead of exiting onto the missing program.
 */
export async function repairServiceProgram(
	env: ServiceCommandEnv,
	input: { ecid: string; log: (line: string) => void },
): Promise<ServiceProgramRepair> {
	const manager = serviceManagerFor(env.platform)
	if (!manager) return { kind: 'ok' }
	const paths = servicePaths({ apiUrl: env.apiUrl, ecid: input.ecid, manager })
	const existing = readText(paths.unitPath)
	if (existing === null) return { kind: 'ok' }
	const missing = missingProgram(existing, manager)
	if (!missing) return { kind: managerHoldsOldProgram ? 'repaired' : 'ok' }
	const { log } = input
	log(`Service file: ${missing.message}`)
	const fail = (why: string, fix = 'kody daemon install') => {
		const error = `could not rewrite ${paths.unitPath}: ${why}. Fix: ${fix}`
		log(`Service file: ${error}`)
		return { kind: 'failed' as const, error }
	}
	const entry = programInUnit(existing, manager).entry
	if (!entry || !existsSync(entry)) {
		return fail(
			`the kody CLI it starts (${entry ?? 'unreadable'}) is gone too`,
			'npm install -g @kodycodes/cli && kody daemon install',
		)
	}
	const working = env.nodePath ?? workingNodePath()
	if (!working) {
		return fail('no node was found on PATH or in the usual install folders')
	}
	const node = stableNodePath(working)
	const version = await nodeVersionOf(node)
	const unsupported = version
		? unsupportedNodeMessage({
				version,
				nodePath: node,
				cliVersion: env.clientVersion,
			})
		: `${node} did not answer node --version`
	if (unsupported) return fail(unsupported)
	try {
		const { unit } = expectedUnit(env, input.ecid, manager, {
			node,
			entry,
			version: env.clientVersion,
		})
		writeFileSync(paths.unitPath, unit, { mode: 0o644 })
	} catch (error) {
		return fail(error instanceof Error ? error.message : String(error))
	}
	log(
		`Service file: rewrote ${paths.unitPath} to start ${node} (Node.js v${version}).`,
	)
	if (manager === 'systemd') {
		const reloaded = (env.run ?? runCommand)('systemctl', [
			'--user',
			'daemon-reload',
		])
		if (!reloaded.ok)
			log(
				`Service file: systemctl --user daemon-reload failed: ${reloaded.stderr.trim()}`,
			)
	}
	log(
		manager === 'launchd'
			? 'Service file: launchd keeps the old definition until the next login or `kody daemon install`, so this daemon keeps running in place.'
			: manager === 'taskscheduler'
				? 'Service file: the logon task runs it from the next logon, so this daemon keeps running in place.'
				: 'Service file: systemd starts it from the next restart; this daemon keeps running in place.',
	)
	managerHoldsOldProgram = manager !== 'systemd'
	return { kind: 'repaired' }
}

/**
 * Waits for the service's own daemon (not a terminal or desktop one) to report
 * in on this CLI's version. With `before`, it must be a new process (pid or
 * startedAt changed) since that state.
 */
async function waitForStart(
	env: ServiceCommandEnv,
	statePath: string,
	manager: ServiceManager,
	before: ServiceRuntimeState | null,
) {
	const deadline = Date.now() + (env.startupWaitMs ?? 10_000)
	while (Date.now() < deadline) {
		const state = runtimeState(statePath)
		if (
			state &&
			state.service === manager &&
			compareVersions(state.version, env.clientVersion) >= 0 &&
			(!before ||
				state.pid !== before.pid ||
				state.startedAt !== before.startedAt)
		) {
			return true
		}
		await sleep(250)
	}
	return env.startupWaitMs === 0
}

function tail(path: string, lines: number) {
	const text = readText(path)
	if (!text) return ''
	return text.trimEnd().split('\n').slice(-lines).join('\n')
}

export async function autoUpdateStatus(clientVersion: string) {
	const setting = autoUpdateSetting({
		policy: await readLocalPolicy().catch(() => null),
		sourceBuild: isSourceBuild(clientVersion),
	})
	const store = cliStoreDir()
	const state = readUpdateState(store)
	const current = readCurrent(store)
	return {
		enabled: setting.enabled,
		source: setting.source,
		cliVersion: clientVersion,
		installedVersion: current?.version ?? null,
		latestVersion: state.lastLatest ?? null,
		lastCheckAt: state.lastCheckAt ?? null,
		lastError: state.lastError ?? null,
		store,
		recent: (state.history ?? []).slice(-5),
	}
}

function formatAutoUpdateLine(
	status: Awaited<ReturnType<typeof autoUpdateStatus>>,
) {
	if (status.source === 'source-build') {
		return `  Auto-update: off. ${sourceBuildLine(status.cliVersion)}`
	}
	const lines = [
		status.enabled
			? `  Auto-update: on. The daemon checks npm every ~4h and moves onto new versions after runs finish (off: kody daemon auto-update off).`
			: `  Auto-update: off${status.source === 'env' ? ' (KODY_DAEMON_AUTO_UPDATE)' : ''}. Turn it on with: kody daemon auto-update on`,
	]
	if (status.lastCheckAt) {
		lines.push(
			`    Last check: ${status.lastCheckAt}${status.latestVersion ? `, latest ${status.latestVersion}` : ''}${status.installedVersion ? `, installed ${status.installedVersion}` : ''}`,
		)
	}
	if (status.lastError) lines.push(`    Last error: ${status.lastError}`)
	return lines.join('\n')
}

/** The live daemon running this context on this machine (any launcher). */
function runnerFor(apiUrl: string, ecid: string) {
	const statePath = servicePaths({
		apiUrl,
		ecid,
		manager: serviceManagerFor() ?? 'systemd',
	}).statePath
	return runnerLockHolder(lockPathFor(statePath))
}

/** Liveness of this context's daemon, from the state file it keeps. */
function contextHealth(
	apiUrl: string,
	ecid: string | null | undefined,
	maxAgeSeconds?: number,
) {
	const runner = ecid ? runnerFor(apiUrl, ecid) : null
	return daemonHealth({
		state: ecid
			? runtimeState(
					servicePaths({
						apiUrl,
						ecid,
						manager: serviceManagerFor() ?? 'systemd',
					}).statePath,
				)
			: null,
		alive: (pid) => runner?.pid === pid,
		...(maxAgeSeconds === undefined
			? {}
			: { maxHeartbeatAgeMs: maxAgeSeconds * 1000 }),
	})
}

/**
 * `kody daemon start|stop`: controls the service when one is installed, else
 * stops the terminal or desktop daemon holding the runner lock (it drains).
 */
async function startOrStopRunner(
	env: ServiceCommandEnv,
	input: { ecid: string; manager: ServiceManager | null; start: boolean },
) {
	const installed =
		input.manager !== null &&
		existsSync(
			servicePaths({
				apiUrl: env.apiUrl,
				ecid: input.ecid,
				manager: input.manager,
			}).unitPath,
		)
	const runner = runnerFor(env.apiUrl, input.ecid)
	const say = (text: string, extra: Record<string, unknown> = {}) =>
		env.write(
			env.json
				? `${JSON.stringify({ ok: true, ecid: input.ecid, message: text, ...extra })}\n`
				: `${text}\n`,
		)
	const stopRequestedPath = input.manager
		? servicePaths({
				apiUrl: env.apiUrl,
				ecid: input.ecid,
				manager: input.manager,
			}).stopRequestedPath
		: null
	if (input.start) {
		if (installed && input.manager) {
			if (stopRequestedPath) rmSync(stopRequestedPath, { force: true })
			await startService({
				manager: input.manager,
				ecid: input.ecid,
				unitPath: servicePaths({
					apiUrl: env.apiUrl,
					ecid: input.ecid,
					manager: input.manager,
				}).unitPath,
				...(env.run ? { run: env.run } : {}),
				...(env.delay ? { delay: env.delay } : {}),
			})
			say('Started the kody daemon service.', { service: input.manager })
			return 0
		}
		if (runner) {
			say(`Already running (${describeHolder(runner)}).`, { runner })
			return 0
		}
		throw new Error(
			'No kody daemon service is installed for this context. Install one with `kody daemon install`, or run `kody daemon` in a terminal.',
		)
	}
	if (installed && input.manager) {
		stopService({
			manager: input.manager,
			ecid: input.ecid,
			statePath: servicePaths({
				apiUrl: env.apiUrl,
				ecid: input.ecid,
				manager: input.manager,
			}).statePath,
			...(env.run ? { run: env.run } : {}),
		})
		if (stopRequestedPath)
			writeJson(stopRequestedPath, { at: new Date().toISOString() })
		// The service may be stopped while a terminal or desktop daemon holds
		// the lock: stop that one too, since it is what runs this context.
		const other =
			runner && runner.pid > 0 && runner.launcher !== input.manager
				? runner
				: null
		if (other) stopDaemonProcess(other.pid)
		say(
			`Stopped the kody daemon service after runs in flight finish.${other ? ` Also stopping the kody daemon that held this context (${describeHolder(other)}).` : ''} It starts again at the next login or boot, or with \`kody daemon start\`.`,
			{ service: input.manager, ...(other ? { runner: other } : {}) },
		)
		return 0
	}
	if (!runner || runner.pid <= 0) {
		say('No kody daemon is running this context.')
		return 0
	}
	stopDaemonProcess(runner.pid)
	say(
		`Stopping the kody daemon (${describeHolder(runner)}) after runs in flight finish.`,
		{ runner },
	)
	return 0
}

/**
 * SIGTERM drains a daemon's runs. Windows cannot signal another process, so
 * end the daemon and its workerd children instead.
 */
function stopDaemonProcess(pid: number) {
	if (process.platform === 'win32') killProcessTree(pid, 'win32')
	else process.kill(pid, 'SIGTERM')
}

/** `kody daemon env [list] | set KEY=VALUE... | unset KEY...`. */
export async function runDaemonEnvCommand(
	env: ServiceCommandEnv,
	input: { action: string | undefined; args: Array<string>; context?: string },
) {
	const usage =
		'Usage: kody daemon env [list] | set KEY=VALUE [KEY=VALUE...] | unset KEY [KEY...] [--context <name>] [--json]'
	const action = input.action ?? 'list'
	let applyFailed = false
	if (action === 'set' || action === 'unset') {
		if (input.args.length === 0) throw new Error(usage)
		if (action === 'set') {
			const keys = await saveServiceEnvAssignments(input.args)
			for (const key of keys.filter(looksSecret)) {
				env.write(
					`${key} looks like a secret. The service file stores it in plain text; keep secrets in Kody credentials instead.\n`,
				)
			}
		} else {
			for (const key of input.args) validateServiceEnvKey(key)
			await updateServiceEnv({ unset: input.args })
		}
		const applied = await applyServiceEnv(env, input.context)
		applyFailed = !applied.ok
		if (!env.json) {
			env.write(
				`${action === 'set' ? 'Saved' : 'Removed'} ${input.args.map((arg) => arg.split('=')[0]).join(', ')} for the kody daemon service. ${applied.message}\n`,
			)
		}
	} else if (action !== 'list') {
		throw new Error(usage)
	}
	const configured = readServiceEnvSync()
	if (env.json) {
		env.write(
			`${JSON.stringify(
				applyFailed ? { env: configured, ok: false } : { env: configured },
				null,
				2,
			)}\n`,
		)
		return applyFailed ? 1 : 0
	}
	if (action === 'list') {
		const keys = Object.keys(configured)
		env.write(
			keys.length === 0
				? 'No service environment set. Add one with: kody daemon env set KEY=VALUE\n'
				: `${keys.map((key) => `${key}=${configured[key]}`).join('\n')}\n`,
		)
	}
	return applyFailed ? 1 : 0
}

/** Rewrites an installed service file with the configured env and restarts it. */
async function applyServiceEnv(
	env: ServiceCommandEnv,
	context?: string,
): Promise<{ ok: boolean; message: string }> {
	const manager = serviceManagerFor(env.platform)
	const ecid = localContextId(env.apiUrl, context)
	if (!manager || !ecid) {
		return { ok: true, message: 'It applies when you run: kody daemon install' }
	}
	const { paths, unit, envPlan } = expectedUnit(env, ecid, manager)
	if (!existsSync(paths.unitPath)) {
		return { ok: true, message: 'It applies when you run: kody daemon install' }
	}
	if (envPlan.handAdded.length > 0) {
		env.write(`${handAddedWarning(envPlan.handAdded)}\n`)
	}
	const result = await installService({
		unit,
		paths,
		ecid,
		restart: true,
		...(env.run ? { run: env.run } : {}),
		...(env.delay ? { delay: env.delay } : {}),
	})
	for (const warning of result.warnings) env.write(`${warning}\n`)
	if (result.failed) {
		return {
			ok: false,
			message:
				'Rewrote the service file, but could not load the daemon service. Run: kody daemon install',
		}
	}
	return {
		ok: true,
		message: result.changed
			? 'Rewrote the service file and restarted the daemon so it uses it.'
			: 'The service file already had it.',
	}
}

/** `kody daemon auto-update on|off|status`. */
export async function runAutoUpdateCommand(
	env: Pick<ServiceCommandEnv, 'write' | 'json' | 'clientVersion'>,
	action: string | undefined,
) {
	if (action === 'on' || action === 'off') {
		await setLocalAutoUpdateEnabled({ enabled: action === 'on' })
	} else if (action !== undefined && action !== 'status') {
		throw new Error(
			'Usage: kody daemon auto-update [on | off | status] [--json]',
		)
	}
	const status = await autoUpdateStatus(env.clientVersion)
	if (env.json) {
		env.write(`${JSON.stringify(status, null, 2)}\n`)
		return 0
	}
	if (action === 'on' || action === 'off') {
		env.write(
			action === 'on'
				? 'Auto-update is on for every kody daemon on this machine. Running daemons pick it up at their next check.\n'
				: 'Auto-update is off for every kody daemon on this machine. Update by hand with: kody update\n',
		)
		if (status.source === 'source-build') {
			env.write(`${sourceBuildLine(status.cliVersion)}\n`)
		}
		if (status.source === 'env' && action === 'on') {
			env.write(
				'KODY_DAEMON_AUTO_UPDATE still turns it off for daemons started with it.\n',
			)
		}
		return 0
	}
	env.write(`${formatAutoUpdateLine(status)}\n`)
	if (status.recent.length > 0) {
		env.write('  Recent updates:\n')
		for (const event of status.recent) {
			env.write(
				`    ${event.at} ${event.from} -> ${event.to}: ${event.outcome}${event.detail ? ` (${event.detail})` : ''}\n`,
			)
		}
	}
	return 0
}

/** `kody daemon install|status|logs|restart|uninstall`. */
export async function runDaemonServiceCommand(
	env: ServiceCommandEnv,
	input: {
		sub: string
		context?: string
		keyStorage?: string
		lines?: string
		maxAge?: string
		follow?: boolean
		unregister?: boolean
		revoke: (ecid: string) => Promise<void>
	},
): Promise<number> {
	const ecid = localContextId(env.apiUrl, input.context)
	const manager = serviceManagerFor(env.platform)
	if (input.sub === 'health') {
		const maxAge = input.maxAge === undefined ? undefined : Number(input.maxAge)
		if (maxAge !== undefined && !(Number.isFinite(maxAge) && maxAge > 0)) {
			throw new Error('--max-age needs a number of seconds above 0.')
		}
		const health = contextHealth(env.apiUrl, ecid, maxAge)
		const autoUpdate = await autoUpdateStatus(env.clientVersion)
		env.write(
			env.json
				? `${JSON.stringify(
						{
							...health,
							ecid,
							autoUpdate: {
								enabled: autoUpdate.enabled,
								latestVersion: autoUpdate.latestVersion,
								lastCheckAt: autoUpdate.lastCheckAt,
								lastError: autoUpdate.lastError,
							},
						},
						null,
						2,
					)}\n`
				: `${health.healthy ? 'Healthy' : 'Unhealthy'}: ${health.message}\n`,
		)
		return health.healthy ? 0 : 1
	}
	if (input.sub === 'status') {
		const planned =
			ecid && manager && !ephemeral(env)
				? expectedUnit(env, ecid, manager)
				: null
		if (
			planned?.existing &&
			planned.envPlan.handAdded.length > 0 &&
			!env.json
		) {
			env.write(`${handAddedWarning(planned.envPlan.handAdded)}\n`)
		}
		const status = serviceStatus({
			apiUrl: env.apiUrl,
			ecid,
			cliVersion: env.clientVersion,
			expectedUnit: planned?.unit ?? null,
			...(planned ? { ignoreEnvKeys: planned.envPlan.ignoreKeys } : {}),
			keyWrap: ecid ? storedKeyWrap(env.apiUrl, ecid) : null,
			...(env.run ? { run: env.run } : {}),
			...(env.platform ? { platform: env.platform } : {}),
			isRoot: isRoot(env),
			...(env.tmpDir === undefined ? {} : { tmpDir: env.tmpDir }),
		})
		const name = ecid ? readStoredContext(env.apiUrl, ecid)?.name : undefined
		const autoUpdate = await autoUpdateStatus(env.clientVersion)
		const runner = ecid ? runnerFor(env.apiUrl, ecid) : null
		const health = runner ? contextHealth(env.apiUrl, ecid) : null
		env.write(
			env.json
				? `${JSON.stringify(
						{
							...status,
							health,
							contextName: name ?? null,
							contexts: storedContextIds(env.apiUrl).map((id) => ({
								ecid: id,
								name: readStoredContext(env.apiUrl, id)?.name ?? null,
							})),
							runner,
							autoUpdate,
						},
						null,
						2,
					)}\n`
				: `${formatServiceStatus(status, name)}\n${runner ? `  Runner: ${describeHolder(runner)}\n` : ''}${health ? `  Connection: ${health.healthy ? '' : 'unhealthy. '}${health.message}\n` : ''}${formatAutoUpdateLine(autoUpdate)}\n`,
		)
		// A daemon from before health reporting is not a problem by itself.
		const lostKody =
			health !== null && !health.healthy && health.reason !== 'no-health-data'
		return status.problems.length === 0 && !lostKody ? 0 : 1
	}
	if (input.sub === 'stop' || input.sub === 'start') {
		if (!ecid)
			throw new Error('This machine has no registered execution context.')
		return await startOrStopRunner(env, {
			ecid,
			manager,
			start: input.sub === 'start',
		})
	}
	if (
		input.sub === 'uninstall' &&
		ecid &&
		isContextGoneForGood(env.apiUrl, ecid)
	) {
		forgetLocalContext(env, ecid)
		env.write(
			`Removed ${ecid}'s local key and any kody daemon service for it. Kody revoked or deleted this context, so it can never connect again.\n`,
		)
		return 0
	}
	if (!manager) throw new Error(unsupportedPlatformMessage)
	if (!ecid) {
		throw new Error(
			input.context
				? `No execution context ${input.context} is registered on this machine.`
				: 'This machine has no registered execution context. Run `kody connect --name <name>`.',
		)
	}
	const paths = servicePaths({ apiUrl: env.apiUrl, ecid, manager })
	if (input.sub === 'install') {
		const status = await installDaemonService(env, {
			ecid,
			...(input.keyStorage ? { keyStorage: input.keyStorage } : {}),
		})
		return status.ok ? 0 : 1
	}
	if (input.sub === 'logs') {
		if (!existsSync(paths.logPath)) {
			env.write(
				`No service log yet at ${paths.logPath}. Install the service with: kody daemon install\n`,
			)
			return 1
		}
		const lines = input.lines ? Number(input.lines) : 100
		if (!Number.isInteger(lines) || lines < 1)
			throw new Error('--lines must be a positive whole number.')
		if (input.follow) {
			const child = spawn('tail', ['-n', String(lines), '-F', paths.logPath], {
				stdio: 'inherit',
			})
			return await new Promise<number>((resolve) => {
				const stop = () => child.kill('SIGTERM')
				process.once('SIGINT', stop)
				child.on('exit', () => resolve(0))
			})
		}
		env.write(`${tail(paths.logPath, lines)}\n`)
		return 0
	}
	if (!existsSync(paths.unitPath)) {
		throw new Error(
			'The kody daemon service is not installed. Install it with: kody daemon install',
		)
	}
	if (input.sub === 'restart') {
		rmSync(paths.stopRequestedPath, { force: true })
		const before = runtimeState(paths.statePath)
		await restartService({
			manager,
			ecid,
			statePath: paths.statePath,
			unitPath: paths.unitPath,
			...(env.run ? { run: env.run } : {}),
			...(env.delay ? { delay: env.delay } : {}),
		})
		env.write(
			'Restarting the kody daemon service. Runs in flight finish first.\n',
		)
		if (
			await waitForStart(
				{ ...env, clientVersion: before?.version ?? env.clientVersion },
				paths.statePath,
				manager,
				before,
			)
		) {
			env.write('The service is back up.\n')
		}
		return 0
	}
	if (input.sub === 'uninstall') {
		uninstallService({ paths, ecid, ...(env.run ? { run: env.run } : {}) })
		env.write(
			`Removed the kody daemon service for ${ecid}. The context stays registered.\n`,
		)
		const unregister =
			input.unregister ??
			(env.confirm
				? await env.confirm(
						`Also revoke ${ecid} in Kody so this machine can no longer run code?`,
						false,
					)
				: false)
		if (unregister) {
			await input.revoke(ecid)
			forgetLocalContext(env, ecid)
			env.write(
				`Revoked ${ecid} and removed its local key. Delete it for good with: kody context delete ${ecid}\n`,
			)
		} else {
			env.write(
				`To stop Kody from routing runs here, revoke it with: kody context revoke ${ecid}\n`,
			)
		}
		return 0
	}
	throw new Error(
		'Usage: kody daemon [install | status [--json] | logs [--lines <n>] [--follow] | restart | start | stop | uninstall [--unregister] | auto-update [on | off | status]]',
	)
}

/** After `kody context register`: offer the service (default yes). */
export async function offerInstall(
	env: ServiceCommandEnv,
	input: {
		ecid: string
		install?: boolean
		keyStorage?: string
	},
) {
	const manager = serviceManagerFor(env.platform)
	if (input.install === false) return false
	if (!manager || ephemeral(env) || isRoot(env)) {
		if (input.install) {
			if (!manager) throw new Error(unsupportedPlatformMessage)
			const how = ephemeral(env)
			if (how) throw new Error(npxRefusal(how))
			throw new Error('Refusing to install the kody daemon service as root.')
		}
		if (!manager) env.write(`${unsupportedPlatformMessage}\n`)
		else if (!isRoot(env)) {
			env.write(
				'To keep it running after reboots, install the CLI globally (npm install -g @kodycodes/cli) and run: kody daemon install\n',
			)
		}
		return false
	}
	const yes =
		input.install ??
		(env.yes
			? true
			: env.confirm
				? await env.confirm(
						'Run it as a background service that starts at boot and restarts after crashes?',
						true,
					)
				: false)
	if (!yes) {
		env.write(
			'Start it with: kody daemon (or keep it running with: kody daemon install)\n',
		)
		return false
	}
	const status = await installDaemonService(env, {
		ecid: input.ecid,
		...(input.keyStorage ? { keyStorage: input.keyStorage } : {}),
	})
	return status.ok
}

/**
 * After `kody context revoke|delete`: the key can never connect again, so
 * remove this machine's service and local state for it. When the person keeps
 * the service, the context is marked gone so names and defaults skip it.
 */
export async function offerUninstallAfterRevoke(
	env: ServiceCommandEnv,
	input: { ref: string; ecid: string | null; reason: 'revoked' | 'deleted' },
) {
	const ecid = input.ecid
	if (!ecid) return
	const manager = serviceManagerFor(env.platform)
	const paths = manager
		? servicePaths({ apiUrl: env.apiUrl, ecid, manager })
		: null
	const hasService = paths !== null && existsSync(paths.unitPath)
	if (hasService) {
		const yes = env.yes
			? true
			: env.confirm
				? await env.confirm(
						'This machine runs it as a background service. Remove the service?',
						true,
					)
				: true
		if (!yes) {
			markContextGoneForGood(env.apiUrl, ecid, input.reason)
			env.write(
				`The service will stop on its own and stay stopped. Remove it and its local key later with: kody daemon uninstall --context ${ecid}\n`,
			)
			return
		}
	}
	forgetLocalContext(env, ecid)
	env.write(
		hasService
			? `Removed the kody daemon service for ${ecid} and its local key.\n`
			: `Removed the local key for ${ecid} from this machine.\n`,
	)
}

/**
 * `kody update`: install the latest CLI globally, then let the new CLI
 * repair each installed service, which restarts it after runs in flight
 * finish.
 */
export async function runUpdate(env: ServiceCommandEnv) {
	const how = ephemeral(env)
	if (how) {
		env.write(
			`This kody runs from ${how}, which always fetches the latest version. For a background service, install it globally:\n  npm install -g @kodycodes/cli\n`,
		)
		return 0
	}
	env.write('Installing the latest @kodycodes/cli globally...\n')
	const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
	const installed = spawnSync(npm, ['install', '-g', '@kodycodes/cli@latest'], {
		stdio: 'inherit',
		shell: process.platform === 'win32',
	})
	if (installed.status !== 0) {
		throw new Error(
			`npm install -g @kodycodes/cli@latest failed${installed.error ? ` (${installed.error.message})` : ''}. Fix the npm error above and run \`kody update\` again.`,
		)
	}
	const manager = serviceManagerFor(env.platform)
	const services = manager
		? liveStoredContextIds(env.apiUrl).filter((ecid) =>
				existsSync(
					servicePaths({ apiUrl: env.apiUrl, ecid, manager }).unitPath,
				),
			)
		: []
	let ready = 0
	for (const ecid of services) {
		const repaired = spawnSync(
			process.execPath,
			[
				program(env).entry,
				'daemon',
				'install',
				'--context',
				ecid,
				'--api-url',
				env.apiUrl,
				'--yes',
			],
			{ stdio: 'inherit' },
		)
		if (repaired.status === 0) ready++
		else
			env.write(
				`The service for ${ecid} is not running this version. Check it with: kody daemon status --context ${ecid}\n`,
			)
	}
	const version = spawnSync(process.execPath, [program(env).entry, 'version'], {
		encoding: 'utf8',
	}).stdout.trim()
	env.write(
		`kody is now ${version || 'up to date'}.${ready === 0 ? '' : ` ${ready} service(s) running it.`}\n`,
	)
	return ready === services.length ? 0 : 1
}
