import type { WrappingKeySource } from '../src/execution-context/keystore.js'
import assert from 'node:assert/strict'
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	readFileSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import os, { tmpdir } from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
import { dirname, join } from 'node:path'
import { mock, test } from 'node:test'
import type { CommandRunner } from '../src/execution-context/service.js'

const configHome = mkdtempSync(join(tmpdir(), 'kody-daemon-service-'))
// macOS ignores XDG_CONFIG_HOME, and Windows uses APPDATA. Keep daemon
// runtime state inside this test's directory on every native build runner.
mock.method(os, 'homedir', () => configHome)
syncBuiltinESMExports()
process.env.XDG_CONFIG_HOME = configHome
process.env.APPDATA = configHome
delete process.env.KODY_CONTEXT_KEY_PASSPHRASE

const { generateContextKey, importContextKey } =
	await import('../src/execution-context/client.js')
const { runDaemon } = await import('../src/execution-context/daemon.js')
const keystore = await import('../src/execution-context/keystore.js')
const service = await import('../src/execution-context/service.js')
const runnerLock = await import('../src/execution-context/runner-lock.js')
const serviceCommands =
	await import('../src/execution-context/service-commands.js')

const apiUrl = 'https://api.kody.test'
const entry = join(configHome, 'cli', 'dist', 'bin.js')
writeFileSync(join(configHome, 'placeholder'), '')
mkdirSync(join(configHome, 'cli', 'dist'), { recursive: true })
writeFileSync(entry, '')
const program = { node: process.execPath, entry, version: '1.2.3' }

function unitInput(
	manager: 'systemd' | 'launchd' | 'taskscheduler',
	ecid = 'ec_unit',
) {
	return {
		ecid,
		contextName: 'Build box',
		apiUrl,
		program,
		paths: service.servicePaths({ apiUrl, ecid, manager }),
		platform:
			manager === 'systemd'
				? 'linux'
				: manager === 'launchd'
					? 'darwin'
					: 'win32',
		env: {
			KODY_API_TOKEN: 'kody_at_secret',
			KODY_CONTEXT_KEY_PASSPHRASE: 'hunter2',
		},
	} as const
}

function assertNoSecrets(text: string) {
	assert.doesNotMatch(text, /kody_at_secret|hunter2|TOKEN|PASSPHRASE/)
}

test('the systemd unit restarts on crashes, not on a revoke, and holds no secrets', () => {
	const unit = service.systemdUnit(unitInput('systemd'))
	for (const line of [
		'Restart=always',
		'RestartSec=10',
		'StartLimitIntervalSec=300',
		'StartLimitBurst=5',
		`RestartPreventExitStatus=${service.stayStoppedExitCode}`,
		'WantedBy=default.target',
	]) {
		assert.ok(unit.includes(`\n${line}\n`), line)
	}
	assert.match(unit, /^Environment="PATH=[^"]*\/usr\/bin[^"]*"$/m)
	assert.match(unit, /^Environment="KODY_DAEMON_SERVICE=systemd"$/m)
	assert.match(
		unit,
		new RegExp(
			`^WorkingDirectory=.*${'/kody/contexts/ec_unit'.replace(/\//g, '[\\\\/]')}$`,
			'm',
		),
	)
	assert.match(
		unit,
		/StandardOutput=append:.*[\\/]contexts[\\/]ec_unit[\\/]daemon\.log/,
	)
	assert.match(
		unit,
		/ExecStart=".*node(?:\.exe)?" ".*bin\.js" "daemon" "--context" "ec_unit" "--api-url" "https:\/\/api\.kody\.test"$/m,
	)
	assertNoSecrets(unit)
	assert.deepEqual(service.programInUnit(unit, 'systemd'), {
		node: process.execPath,
		entry,
	})
})

test('the LaunchAgent runs at load, keeps only failed exits alive, and holds no secrets', () => {
	const plist = service.launchdPlist({
		...unitInput('launchd'),
		contextName: 'a <b> & "c"',
	})
	assert.match(
		plist,
		/<key>Label<\/key>\s*<string>codes\.kody\.daemon\.ec_unit<\/string>/,
	)
	assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/)
	assert.match(
		plist,
		/<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/,
	)
	assert.match(plist, /<key>ThrottleInterval<\/key>\s*<integer>10<\/integer>/)
	assert.match(
		plist,
		/<key>PATH<\/key>\s*<string>[^<]*\/opt\/homebrew\/bin[^<]*<\/string>/,
	)
	assert.match(
		plist,
		/<key>WorkingDirectory<\/key>\s*<string>[^<]*[\\/]contexts[\\/]ec_unit<\/string>/,
	)
	assert.match(
		plist,
		/<key>StandardOutPath<\/key>\s*<string>[^<]*daemon\.log<\/string>/,
	)
	assertNoSecrets(plist)
	assert.deepEqual(service.programInUnit(plist, 'launchd'), {
		node: process.execPath,
		entry,
	})
	assert.ok(
		service
			.servicePaths({
				apiUrl,
				ecid: 'ec_unit',
				manager: 'launchd',
				home: '/Users/k',
			})
			.unitPath.replaceAll('\\', '/')
			.endsWith(
				'/Users/k/Library/LaunchAgents/codes.kody.daemon.ec_unit.plist',
			),
	)
})

test('install refuses an npx, pnpm dlx, or bunx copy of the CLI and says how to fix it', async () => {
	for (const [path, how] of [
		['/home/u/.npm/_npx/9f2/node_modules/@kodycodes/cli/dist/bin.js', 'npx'],
		[
			'/home/u/.cache/pnpm/dlx/abc/node_modules/@kodycodes/cli/dist/bin.js',
			'pnpm dlx',
		],
		[
			'/tmp/bunx-1000-@kodycodes/cli/node_modules/@kodycodes/cli/dist/bin.js',
			'bunx',
		],
	] as const) {
		assert.equal(service.ephemeralRuntimeReason(path, null), how)
	}
	assert.equal(
		service.ephemeralRuntimeReason(
			'/usr/local/lib/node_modules/@kodycodes/cli/dist/bin.js',
			'/tmp',
		),
		null,
	)
	await assert.rejects(
		serviceCommands.installDaemonService(
			{
				apiUrl,
				clientVersion: '1.2.3',
				write: () => {},
				platform: 'linux',
				isRoot: false,
				entryPath:
					'/home/u/.npm/_npx/9f2/node_modules/@kodycodes/cli/dist/bin.js',
				run: () => assert.fail('must not touch systemctl'),
			},
			{ ecid: 'ec_unit' },
		),
		/running from npx[\s\S]*npm install -g @kodycodes\/cli[\s\S]*kody daemon install/,
	)
})

test('the Windows logon task supervises the daemon without secrets or admin rights', () => {
	assert.equal(service.serviceManagerFor('win32'), 'taskscheduler')
	const input = unitInput('taskscheduler')
	const script = service.taskSchedulerScript(input)
	assertNoSecrets(script)
	// Windows PowerShell 5.1 reads BOM-less scripts as the ANSI code page.
	assert.ok(script.startsWith('\ufeff#'))
	assert.match(script, /\$env:KODY_DAEMON_SERVICE = 'taskscheduler'/)
	assert.match(script, /if \(\$LASTEXITCODE -eq \d+\) \{ break \}/)
	assert.match(script, / 'daemon' '--context' 'ec_unit' /)
	assert.deepEqual(service.programInUnit(script, 'taskscheduler'), {
		node: program.node,
		entry: program.entry,
	})
	const quoted = service.taskSchedulerScript({
		...input,
		program: { ...program, node: "C:\\Users\\O'Neil\\node.exe" },
	})
	assert.equal(
		service.programInUnit(quoted, 'taskscheduler').node,
		"C:\\Users\\O'Neil\\node.exe",
	)
	const xml = service.scheduledTaskXml({
		ecid: 'ec_unit',
		scriptPath: 'C:\\Users\\me & you\\daemon-task.ps1',
		workingDir: 'C:\\Users\\me & you',
		user: 'DESK\\me',
	})
	assertNoSecrets(xml)
	assert.match(xml, /<LogonTrigger>[\s\S]*<UserId>DESK\\me<\/UserId>/)
	assert.match(xml, /<LogonType>InteractiveToken<\/LogonType>/)
	assert.match(xml, /<RunLevel>LeastPrivilege<\/RunLevel>/)
	assert.match(xml, /<URI>\\Kody\\kody-daemon-ec_unit<\/URI>/)
	assert.match(xml, /-WindowStyle Hidden -File &quot;C:\\Users\\me &amp; you/)
})

test('Task Scheduler status, restart, and disable drive schtasks', async () => {
	const calls: Array<Call> = []
	let state = 'Running'
	const run: CommandRunner = (command, args) => {
		calls.push([command, ...args])
		if (command === 'powershell.exe')
			return { ok: true, stdout: `${state}\r\n`, stderr: '' }
		return { ok: true, stdout: '', stderr: '' }
	}
	const paths = service.servicePaths({
		apiUrl,
		ecid: 'ec_win',
		manager: 'taskscheduler',
	})
	assert.match(paths.unitPath, /daemon-task\.ps1$/)
	const unit = service.taskSchedulerScript({
		...unitInput('taskscheduler', 'ec_win'),
		paths,
	})
	const status = service.serviceStatus({
		apiUrl,
		ecid: 'ec_win',
		cliVersion: '1.2.3',
		platform: 'win32',
		isRoot: false,
		run,
		readText: (path) => (path === paths.unitPath ? unit : null),
		expectedUnit: unit,
		tmpDir: null,
	})
	assert.equal(status.manager, 'taskscheduler')
	assert.equal(status.installed, true)
	assert.equal(status.enabled, true)
	assert.equal(status.running, true)
	state = 'Disabled'
	const disabled = service.serviceStatus({
		apiUrl,
		ecid: 'ec_win',
		cliVersion: '1.2.3',
		platform: 'win32',
		isRoot: false,
		run,
		readText: (path) => (path === paths.unitPath ? unit : null),
		tmpDir: null,
	})
	assert.equal(disabled.enabled, false)
	calls.length = 0
	await service.restartService({
		manager: 'taskscheduler',
		ecid: 'ec_win',
		run,
	})
	assert.deepEqual(calls, [
		['schtasks.exe', '/Run', '/TN', '\\Kody\\kody-daemon-ec_win'],
	])
	calls.length = 0
	await service.startService({ manager: 'taskscheduler', ecid: 'ec_win', run })
	assert.deepEqual(calls, [
		['schtasks.exe', '/Change', '/TN', '\\Kody\\kody-daemon-ec_win', '/ENABLE'],
		['schtasks.exe', '/Run', '/TN', '\\Kody\\kody-daemon-ec_win'],
	])
	calls.length = 0
	service.stopService({ manager: 'taskscheduler', ecid: 'ec_win', run })
	assert.deepEqual(calls, [
		['schtasks.exe', '/End', '/TN', '\\Kody\\kody-daemon-ec_win'],
	])
	calls.length = 0
	service.disableOwnService({ manager: 'taskscheduler', ecid: 'ec_win', run })
	assert.deepEqual(calls, [
		[
			'schtasks.exe',
			'/Change',
			'/TN',
			'\\Kody\\kody-daemon-ec_win',
			'/DISABLE',
		],
	])
})

test('install refuses root and unsupported platforms with a clear message', async () => {
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: () => {},
		entryPath: entry,
		run: () => assert.fail('must not run'),
	}
	await assert.rejects(
		serviceCommands.installDaemonService(
			{ ...env, platform: 'linux', isRoot: true },
			{ ecid: 'ec_unit' },
		),
		/Refusing to install the kody daemon service as root/,
	)
	await assert.rejects(
		serviceCommands.installDaemonService(
			{ ...env, platform: 'freebsd', isRoot: false },
			{ ecid: 'ec_unit' },
		),
		/supported on Linux \(systemd\), macOS \(launchd\), and Windows \(Task Scheduler\)/,
	)
})

type Call = Array<string>
function fakeSystemd(state: {
	active: boolean
	enabled: boolean
	linger: 'yes' | 'no'
	pid?: number
}) {
	const calls: Array<Call> = []
	const run: CommandRunner = (command, args) => {
		calls.push([command, ...args])
		if (command === 'loginctl')
			return { ok: true, stdout: `${state.linger}\n`, stderr: '' }
		if (args[1] === 'show') {
			return {
				ok: true,
				stdout: `ActiveState=${state.active ? 'active' : 'inactive'}\nUnitFileState=${state.enabled ? 'enabled' : 'disabled'}\nMainPID=${state.active ? (state.pid ?? 4242) : 0}\n`,
				stderr: '',
			}
		}
		if (args[1] === 'is-active')
			return {
				ok: state.active,
				stdout: state.active ? 'active\n' : 'inactive\n',
				stderr: '',
			}
		if (args[1] === 'start' || args[1] === 'restart') state.active = true
		if (args[1] === 'enable') state.enabled = true
		return { ok: true, stdout: '', stderr: '' }
	}
	return { calls, run }
}

async function storeContext(
	ecid: string,
	wrapping: WrappingKeySource,
	name = 'Build box',
	orgSlug: string | null = null,
	credentialAccount = 'legacy',
) {
	const { publicKeyJwk, privateKeyJwk } = await generateContextKey()
	await keystore.saveContext({
		context: {
			version: 1,
			ecid,
			name,
			apiUrl,
			orgSlug,
			...(credentialAccount ? { credentialAccount } : {}),
			publicKeyJwk,
		},
		privateJwk: privateKeyJwk,
		wrapping,
	})
	return privateKeyJwk
}

test('status names each problem with the command that fixes it', () => {
	const notInstalled = service.serviceStatus({
		apiUrl,
		ecid: 'ec_status',
		cliVersion: '1.2.3',
		platform: 'linux',
		isRoot: false,
		run: fakeSystemd({ active: false, enabled: false, linger: 'no' }).run,
	})
	assert.deepEqual(
		notInstalled.problems.map((p) => [p.code, p.fix]),
		[['not-installed', 'kody daemon install']],
	)
	const unitPath = service.servicePaths({
		apiUrl,
		ecid: 'ec_status',
		manager: 'systemd',
	}).unitPath
	const unit = service.systemdUnit({
		...unitInput('systemd', 'ec_status'),
		program: { ...program, node: '/gone/node' },
	})
	const broken = service.serviceStatus({
		apiUrl,
		ecid: 'ec_status',
		cliVersion: '1.2.3',
		tmpDir: null,
		expectedUnit: 'something else',
		keyWrap: 'passphrase',
		platform: 'linux',
		isRoot: false,
		readText: (path) => (path === unitPath ? unit : null),
		run: fakeSystemd({ active: false, enabled: false, linger: 'no' }).run,
	})
	const fixes = Object.fromEntries(broken.problems.map((p) => [p.code, p.fix]))
	assert.deepEqual(Object.keys(fixes).sort(), [
		'key-needs-passphrase',
		'linger-disabled',
		'not-enabled',
		'not-running',
		'program-missing',
		'unit-outdated',
	])
	assert.match(fixes['linger-disabled']!, /^sudo loginctl enable-linger \S+$/)
	assert.equal(fixes['program-missing'], 'kody daemon install')
	assert.equal(
		fixes['key-needs-passphrase'],
		'kody daemon install --key-storage file',
	)
	const text = service.formatServiceStatus(broken, 'Build box')
	assert.match(
		text,
		/\[linger-disabled\][^\n]*\n\s+Fix: sudo loginctl enable-linger/,
	)
	// A stop you asked for is not a crash: no not-running problem.
	const stopRequested = service.servicePaths({
		apiUrl,
		ecid: 'ec_status',
		manager: 'systemd',
	}).stopRequestedPath
	service.writeJson(stopRequested, { at: '2026-11-05T00:00:00.000Z' })
	const stopped = service.serviceStatus({
		apiUrl,
		ecid: 'ec_status',
		cliVersion: '1.2.3',
		tmpDir: null,
		expectedUnit: 'something else',
		keyWrap: 'passphrase',
		platform: 'linux',
		isRoot: false,
		readText: (path) => (path === unitPath ? unit : null),
		run: fakeSystemd({ active: false, enabled: false, linger: 'no' }).run,
	})
	assert.deepEqual(stopped.stopRequested, { at: '2026-11-05T00:00:00.000Z' })
	assert.ok(!stopped.problems.some((p) => p.code === 'not-running'))
	assert.match(
		service.formatServiceStatus(stopped),
		/Status: stopped \(kody daemon stop, 2026-11-05T00:00:00\.000Z\); start it with: kody daemon start/,
	)
	rmSync(stopRequested, { force: true })
	assert.match(
		service.formatServiceStatus(broken),
		/crashed or failed to start/,
	)
	const windows = service.serviceStatus({
		apiUrl,
		ecid: null,
		cliVersion: '1.2.3',
		platform: 'freebsd',
	})
	assert.equal(windows.supported, false)
	assert.match(windows.problems[0]!.message, /Windows \(Task Scheduler\)/)
})

test('install writes the unit, starts it, repairs on re-run, and restarts onto a new version', async () => {
	const ecid = 'ec_install'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const systemd = fakeSystemd({ active: false, enabled: false, linger: 'yes' })
	const lines: Array<string> = []
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: (text: string) => lines.push(text),
		platform: 'linux' as const,
		isRoot: false,
		entryPath: entry,
		tmpDir: null,
		run: systemd.run,
		startupWaitMs: 0,
	}
	const status = await serviceCommands.installDaemonService(env, { ecid })
	const paths = service.servicePaths({ apiUrl, ecid, manager: 'systemd' })
	assert.ok(existsSync(paths.unitPath))
	assert.doesNotMatch(
		readFileSync(paths.unitPath, 'utf8'),
		/secret|TOKEN|PASSPHRASE/,
	)
	const verbs = () =>
		systemd.calls.filter((c) => c[0] === 'systemctl').map((c) => c[2])
	assert.deepEqual(verbs().slice(0, 5), [
		'daemon-reload',
		'enable',
		'reset-failed',
		'is-active',
		'start',
	])
	assert.equal(status.running, true)
	assert.deepEqual(status.problems, [])

	systemd.calls.length = 0
	await serviceCommands.installDaemonService(env, { ecid })
	assert.ok(
		!verbs().includes('restart'),
		'an unchanged, current service is left running',
	)

	writeFileSync(paths.unitPath, '[Service]\nExecStart=/old\n')
	service.writeJson(paths.statePath, {
		pid: 4242,
		version: '1.2.3',
		service: 'systemd',
		startedAt: 'x',
	})
	systemd.calls.length = 0
	await serviceCommands.installDaemonService(env, { ecid })
	assert.ok(
		verbs().includes('restart'),
		'a damaged unit is rewritten and restarted',
	)

	service.writeJson(paths.statePath, {
		pid: 4242,
		version: '1.0.0',
		service: 'systemd',
		startedAt: 'x',
	})
	systemd.calls.length = 0
	await serviceCommands.installDaemonService(env, { ecid })
	assert.ok(
		verbs().includes('restart'),
		'a daemon on an older version is restarted onto this one',
	)
})

function fakeLaunchd() {
	const calls: Array<Call> = []
	let loaded = true
	const run: CommandRunner = (command, args) => {
		calls.push([command, ...args])
		if (args[0] === 'bootout') {
			loaded = false
			return { ok: true, stdout: '', stderr: '' }
		}
		if (args[0] === 'bootstrap') {
			loaded = true
			return { ok: true, stdout: '', stderr: '' }
		}
		if (args[0] === 'print')
			return loaded
				? { ok: true, stdout: 'state = running\npid = 493\n', stderr: '' }
				: { ok: false, stdout: '', stderr: 'Could not find service' }
		return { ok: true, stdout: '', stderr: '' }
	}
	return { calls, run }
}

function fakeTaskScheduler() {
	const calls: Array<Call> = []
	const run: CommandRunner = (command, args) => {
		calls.push([command, ...args])
		if (command === 'powershell.exe')
			return { ok: true, stdout: 'Running\r\n', stderr: '' }
		return { ok: true, stdout: '', stderr: '' }
	}
	return { calls, run }
}

test('install leaves a running, current service alone and reports it up without waiting for a new pid', async () => {
	const managers = [
		{
			manager: 'systemd',
			platform: 'linux',
			fake: () => fakeSystemd({ active: true, enabled: true, linger: 'yes' }),
			restarts: (c: Call) => c[2] === 'restart' || c[2] === 'start',
		},
		{
			manager: 'launchd',
			platform: 'darwin',
			fake: fakeLaunchd,
			restarts: (c: Call) => c[1] === 'kickstart' || c[1] === 'bootstrap',
		},
		{
			manager: 'taskscheduler',
			platform: 'win32',
			fake: fakeTaskScheduler,
			restarts: (c: Call) => c[1] === '/Run' || c[1] === '/End',
		},
	] as const
	for (const { manager, platform, fake, restarts } of managers) {
		const ecid = `ec_current_${manager}`
		await storeContext(
			ecid,
			keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
		)
		const { calls, run } = fake()
		const lines: Array<string> = []
		const env = {
			apiUrl,
			clientVersion: '1.2.3',
			write: (text: string) => lines.push(text),
			platform,
			isRoot: false,
			entryPath: entry,
			tmpDir: null,
			run,
			startupWaitMs: 0,
		}
		await serviceCommands.installDaemonService(env, { ecid })
		const paths = service.servicePaths({ apiUrl, ecid, manager })
		service.writeJson(paths.statePath, {
			pid: manager === 'launchd' ? 493 : 4242,
			version: '1.2.3',
			service: manager,
			startedAt: 'x',
		})
		calls.length = 0
		lines.length = 0
		const startedAt = Date.now()
		const status = await serviceCommands.installDaemonService(
			{ ...env, startupWaitMs: 5_000 },
			{ ecid },
		)
		assert.ok(Date.now() - startedAt < 4_000, `${manager} did not wait`)
		assert.deepEqual(calls.filter(restarts), [], `${manager} restarts nothing`)
		assert.equal(status.started, true, manager)
		assert.equal(status.ok, true, manager)
		assert.equal(status.runningVersion, '1.2.3', manager)
		const output = lines.join('')
		assert.match(output, /Checked the kody daemon service/)
		assert.doesNotMatch(output, /has not reported in yet/)
	}
})

test('install does not count a terminal daemon holding the context as the service coming up', async () => {
	const ecid = 'ec_foreground'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const systemd = fakeSystemd({ active: true, enabled: true, linger: 'yes' })
	const lines: Array<string> = []
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: (text: string) => lines.push(text),
		platform: 'linux' as const,
		isRoot: false,
		entryPath: entry,
		tmpDir: null,
		run: systemd.run,
		startupWaitMs: 0,
	}
	await serviceCommands.installDaemonService(env, { ecid })
	const paths = service.servicePaths({ apiUrl, ecid, manager: 'systemd' })
	service.writeJson(paths.statePath, {
		pid: 7777,
		version: '1.2.3',
		service: null,
		startedAt: 'x',
	})
	lines.length = 0
	const status = await serviceCommands.installDaemonService(
		{ ...env, startupWaitMs: 300 },
		{ ecid },
	)
	assert.equal(status.started, false)
	assert.equal(status.ok, false)
	assert.match(lines.join(''), /has not reported in yet/)
})

test('install starts a loaded LaunchAgent that is not running', async () => {
	const ecid = 'ec_launchd_stopped'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const { calls, run } = fakeLaunchd()
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: () => {},
		platform: 'darwin' as const,
		isRoot: false,
		entryPath: entry,
		tmpDir: null,
		run,
		startupWaitMs: 0,
	}
	await serviceCommands.installDaemonService(env, { ecid })
	const stopped: typeof run = (command, args) =>
		args[0] === 'print'
			? (calls.push([command, ...args]),
				{ ok: true, stdout: 'state = not running\n', stderr: '' })
			: run(command, args)
	calls.length = 0
	await serviceCommands.installDaemonService({ ...env, run: stopped }, { ecid })
	const started = calls.filter(
		(c) => c[1] === 'kickstart' || c[1] === 'bootstrap',
	)
	assert.deepEqual(
		started.map((c) => c.slice(0, 2)),
		[['launchctl', 'kickstart']],
	)
	assert.ok(!started[0]?.includes('-k'), 'starts without killing anything')
})

test('a service whose node an upgrade deleted is rewritten onto a node that exists, keeping its CLI entry', async () => {
	const ecid = 'ec_repair'
	const paths = service.servicePaths({ apiUrl, ecid, manager: 'systemd' })
	const gone = '/opt/homebrew/Cellar/node/26.13.1_4/bin/node'
	const writeUnit = (node: string, cliEntry = entry) => {
		mkdirSync(dirname(paths.unitPath), { recursive: true })
		writeFileSync(
			paths.unitPath,
			service.systemdUnit({
				...unitInput('systemd', ecid),
				program: { ...program, node, entry: cliEntry },
			}),
		)
	}
	const { calls, run } = fakeSystemd({
		active: true,
		enabled: true,
		linger: 'yes',
	})
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: () => {},
		platform: 'linux' as const,
		nodePath: process.execPath,
		run,
	}
	const lines: Array<string> = []
	const log = (line: string) => lines.push(line)

	writeUnit(process.execPath)
	assert.deepEqual(
		await serviceCommands.repairServiceProgram(env, { ecid, log }),
		{
			kind: 'ok',
		},
	)
	assert.deepEqual(lines, [])

	writeUnit(gone)
	const repaired = await serviceCommands.repairServiceProgram(env, {
		ecid,
		log,
	})
	assert.equal(repaired.kind, 'repaired')
	const rewritten = service.programInUnit(
		readFileSync(paths.unitPath, 'utf8'),
		'systemd',
	)
	assert.equal(rewritten.entry, entry)
	assert.ok(rewritten.node && existsSync(rewritten.node))
	assert.notEqual(rewritten.node, gone)
	assert.ok(calls.some((c) => c.join(' ') === 'systemctl --user daemon-reload'))
	assert.match(
		lines.join('\n'),
		/no longer exists \(\/opt\/homebrew\/Cellar\/node\/26\.13\.1_4\/bin\/node\)/,
	)
	assert.match(lines.join('\n'), /rewrote .* to start .* \(Node\.js v/)

	// The CLI it starts is gone too: nothing to point at, so it says how to fix it.
	writeUnit(gone, join(configHome, 'gone', 'bin.js'))
	const failed = await serviceCommands.repairServiceProgram(env, { ecid, log })
	assert.equal(failed.kind, 'failed')
	assert.match(
		(failed as { error: string }).error,
		/Fix: npm install -g @kodycodes\/cli && kody daemon install$/,
	)
	rmSync(paths.unitPath, { force: true })

	// launchd keeps the deleted program loaded after the file is fixed, so a
	// later restart in the same process must not exit onto it either.
	const plist = service.servicePaths({ apiUrl, ecid, manager: 'launchd' })
	mkdirSync(dirname(plist.unitPath), { recursive: true })
	writeFileSync(
		plist.unitPath,
		service.launchdPlist({
			...unitInput('launchd', ecid),
			program: { ...program, node: gone },
		}),
	)
	const mac = { ...env, platform: 'darwin' as const }
	assert.deepEqual(
		await serviceCommands.repairServiceProgram(mac, { ecid, log }),
		{ kind: 'repaired' },
	)
	assert.deepEqual(
		await serviceCommands.repairServiceProgram(mac, { ecid, log }),
		{ kind: 'repaired' },
	)
	rmSync(plist.unitPath, { force: true })
})

test('install reloads a LaunchAgent whose loaded definition still starts a deleted node', async () => {
	const ecid = 'ec_launchd_stale'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const gone = '/opt/homebrew/Cellar/node/26.13.1_4/bin/node'
	const { calls, run } = fakeLaunchd()
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: () => {},
		platform: 'darwin' as const,
		isRoot: false,
		entryPath: entry,
		nodePath: process.execPath,
		tmpDir: null,
		run,
		startupWaitMs: 0,
		delay: async () => {},
	}
	await serviceCommands.installDaemonService(env, { ecid })
	const stale: typeof run = (command, args) =>
		args[0] === 'print'
			? (calls.push([command, ...args]),
				{
					ok: true,
					stdout: `state = running\npid = 493\nprogram = ${gone}\narguments = {\n\t\t${gone}\n\t\t${entry}\n\t}\n`,
					stderr: '',
				})
			: run(command, args)
	calls.length = 0
	await serviceCommands.installDaemonService({ ...env, run: stale }, { ecid })
	assert.deepEqual(
		calls
			.filter((c) => c[1] === 'bootout' || c[1] === 'bootstrap')
			.map((c) => c[1]),
		['bootout', 'bootstrap'],
	)
	const status = service.serviceStatus({
		apiUrl,
		ecid,
		cliVersion: '1.2.3',
		platform: 'darwin',
		isRoot: false,
		tmpDir: null,
		run: stale,
	})
	const reload = status.problems.find((p) => p.code === 'unit-reload-pending')
	assert.equal(reload?.fix, 'kody daemon install')
	assert.ok(reload?.message.includes(gone))
})

test('install restarting an older daemon waits for the new process and fails when none reports in', async () => {
	const ecid = 'ec_restart_wait'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const paths = service.servicePaths({ apiUrl, ecid, manager: 'systemd' })
	const systemd = fakeSystemd({ active: true, enabled: true, linger: 'yes' })
	let comesBack = true
	const run: CommandRunner = (command, args) => {
		if (args[1] === 'restart' && comesBack) {
			service.writeJson(paths.statePath, {
				pid: 4242,
				version: '1.2.3',
				service: 'systemd',
				startedAt: 'after-restart',
			})
		}
		return systemd.run(command, args)
	}
	const lines: Array<string> = []
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: (text: string) => lines.push(text),
		platform: 'linux' as const,
		isRoot: false,
		entryPath: entry,
		tmpDir: null,
		run,
		startupWaitMs: 0,
	}
	await serviceCommands.installDaemonService(env, { ecid })
	const older = {
		pid: 4242,
		version: '1.0.0',
		service: 'systemd',
		startedAt: 'before',
	}
	const verbs = () =>
		systemd.calls.filter((c) => c[0] === 'systemctl').map((c) => c[2])

	service.writeJson(paths.statePath, older)
	systemd.calls.length = 0
	const restarted = await serviceCommands.installDaemonService(
		{ ...env, startupWaitMs: 5_000 },
		{ ecid },
	)
	assert.ok(verbs().includes('restart'))
	assert.equal(restarted.started, true)
	assert.equal(restarted.ok, true)

	comesBack = false
	service.writeJson(paths.statePath, older)
	systemd.calls.length = 0
	lines.length = 0
	const failed = await serviceCommands.installDaemonService(
		{ ...env, startupWaitMs: 300 },
		{ ecid },
	)
	assert.ok(verbs().includes('restart'))
	assert.equal(failed.started, false)
	assert.equal(failed.ok, false)
	assert.match(lines.join(''), /has not reported in yet/)
})

test('uninstall removes the service and offers to revoke; revoking offers to uninstall', async () => {
	const ecid = 'ec_uninstall'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const systemd = fakeSystemd({ active: false, enabled: false, linger: 'yes' })
	const questions: Array<string> = []
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: () => {},
		platform: 'linux' as const,
		isRoot: false,
		entryPath: entry,
		tmpDir: null,
		run: systemd.run,
		startupWaitMs: 0,
		confirm: async (question: string) => {
			questions.push(question)
			return true
		},
	}
	await serviceCommands.installDaemonService(env, { ecid })
	const unitPath = service.servicePaths({
		apiUrl,
		ecid,
		manager: 'systemd',
	}).unitPath
	const revoked: Array<string> = []
	await serviceCommands.runDaemonServiceCommand(env, {
		sub: 'uninstall',
		context: ecid,
		revoke: async (id) => {
			revoked.push(id)
		},
	})
	assert.ok(!existsSync(unitPath))
	assert.deepEqual(revoked, [ecid])
	assert.match(questions.at(-1)!, /Also revoke/)
	assert.ok(
		systemd.calls.some(
			(c) =>
				c.join(' ') ===
				`systemctl --user disable --now kody-daemon-${ecid}.service`,
		),
	)
	assert.equal(keystore.readStoredContext(apiUrl, ecid), null)

	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	await serviceCommands.installDaemonService(env, { ecid })
	await serviceCommands.offerUninstallAfterRevoke(env, {
		ref: 'Build box',
		ecid,
		reason: 'revoked',
	})
	assert.ok(!existsSync(unitPath))
	assert.match(questions.at(-1)!, /Remove the service/)
	assert.equal(keystore.readStoredContext(apiUrl, ecid), null)
})

test('a name registered again resolves to the live context, and the revoked one is cleaned up', async () => {
	const name = 'Re-registered box'
	const revoked = 'ec_reregister_a'
	const live = 'ec_reregister_b'
	// Revoked from the website while no daemon ran, so nothing marked it.
	const unmarked = 'ec_reregister_0'
	await storeContext(
		unmarked,
		keystore.fileWrappingKey({ apiUrl, ecid: unmarked, create: true }),
		name,
	)
	const otherOrg = 'ec_reregister_2'
	await storeContext(
		otherOrg,
		keystore.fileWrappingKey({ apiUrl, ecid: otherOrg, create: true }),
		name,
		'other-org',
	)
	const otherAccount = 'ec_reregister_other_account'
	await storeContext(
		otherAccount,
		keystore.fileWrappingKey({ apiUrl, ecid: otherAccount, create: true }),
		name,
		null,
		'other-account',
	)
	// Renamed in Kody, so its local copy still has the old name, but it is live.
	const renamed = 'ec_reregister_1'
	await storeContext(
		renamed,
		keystore.fileWrappingKey({ apiUrl, ecid: renamed, create: true }),
		name,
	)
	await storeContext(
		revoked,
		keystore.fileWrappingKey({ apiUrl, ecid: revoked, create: true }),
		name,
	)
	await storeContext(
		live,
		keystore.fileWrappingKey({ apiUrl, ecid: live, create: true }),
		name,
	)
	service.markContextGoneForGood(apiUrl, revoked, 'revoked')
	assert.equal(serviceCommands.localContextId(apiUrl, revoked), revoked)
	assert.ok(!serviceCommands.liveStoredContextIds(apiUrl).includes(revoked))

	const systemd = fakeSystemd({ active: false, enabled: false, linger: 'yes' })
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: () => {},
		platform: 'linux' as const,
		isRoot: false,
		entryPath: entry,
		tmpDir: null,
		run: systemd.run,
		startupWaitMs: 0,
	}
	assert.deepEqual(
		serviceCommands.forgetGoneContextsNamed(env, {
			name,
			orgSlug: null,
			credentialAccount: 'legacy',
			keep: live,
			live: new Map([
				[live, name],
				[renamed, 'Renamed box'],
			]),
		}),
		[unmarked, revoked],
	)
	assert.equal(keystore.readStoredContext(apiUrl, renamed)?.name, 'Renamed box')
	assert.equal(serviceCommands.localContextId(apiUrl, 'Renamed box'), renamed)
	assert.equal(
		keystore.readStoredContext(apiUrl, otherOrg)?.orgSlug,
		'other-org',
	)
	assert.equal(keystore.readStoredContext(apiUrl, revoked), null)
	assert.equal(
		keystore.readStoredContext(apiUrl, otherAccount)?.credentialAccount,
		'other-account',
	)
	assert.equal(keystore.readStoredContext(apiUrl, unmarked), null)
	assert.equal(keystore.readStoredContext(apiUrl, live)?.name, name)
	assert.ok(serviceCommands.storedContextIds(apiUrl).includes(live))
})

test('registering with a token cannot clean up a runner outside its visible contexts', async () => {
	const ecid = 'ec_token_renamed'
	const name = 'Token runner'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
		name,
		null,
		'',
	)
	const systemd = fakeSystemd({ active: false, enabled: false, linger: 'yes' })
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: () => {},
		platform: 'linux' as const,
		isRoot: false,
		entryPath: entry,
		tmpDir: null,
		run: systemd.run,
		startupWaitMs: 0,
	}
	await serviceCommands.installDaemonService(env, { ecid })
	const { unitPath } = service.servicePaths({
		apiUrl,
		ecid,
		manager: 'systemd',
	})
	const keep = 'ec_token_replacement'
	assert.deepEqual(
		serviceCommands.forgetGoneContextsNamed(env, {
			name,
			orgSlug: null,
			keep,
			live: new Map([[keep, name]]),
		}),
		[],
	)
	assert.equal(keystore.readStoredContext(apiUrl, ecid)?.name, name)
	assert.ok(existsSync(unitPath))
})

test('daemon start by name selects the replacement without removing differently owned or unpinned runners', async () => {
	const { runExecutionContextCommand } =
		await import('../src/execution-context/commands.js')
	for (const [suffix, olderAccount, replacementAccount] of [
		['account', 'first-account', 'second-account'],
		['token', '', undefined],
	] as const) {
		const old = `ec_a_old_${suffix}`
		const replacement = `ec_z_new_${suffix}`
		const name = `runner-${suffix}`
		const orgSlug = 'acme'
		await storeContext(
			old,
			keystore.fileWrappingKey({ apiUrl, ecid: old, create: true }),
			name,
			orgSlug,
			olderAccount,
		)
		const systemd = fakeSystemd({
			active: false,
			enabled: false,
			linger: 'yes',
		})
		const env = {
			apiUrl,
			clientVersion: '1.2.3',
			write: () => {},
			platform: 'linux' as const,
			isRoot: false,
			entryPath: entry,
			tmpDir: null,
			run: systemd.run,
			startupWaitMs: 0,
		}
		const input = {
			apiUrl,
			clientVersion: env.clientVersion,
			write: env.write,
			token: async () => 'kody_at_fixture',
			service: env,
		}
		await serviceCommands.installDaemonService(env, { ecid: old })
		assert.equal(
			await runExecutionContextCommand({
				...input,
				command: 'context',
				positionals: ['register'],
				values: { name, keyStorage: 'file', json: true },
				registrationToken: async () => ({
					token: 'kody_at_fixture',
					credentialAccount: replacementAccount,
				}),
				fetchFn: async (url, init) => {
					if (new URL(String(url)).pathname.endsWith('/registration-challenge'))
						return Response.json({ challenge: 'fixture' })
					return init?.method === 'POST'
						? Response.json({ ecid: replacement, name, owner: { orgSlug } })
						: Response.json({ contexts: [{ id: replacement, name }] })
				},
			}),
			0,
		)
		await serviceCommands.installDaemonService(env, { ecid: replacement })
		systemd.calls.length = 0
		assert.equal(
			await runExecutionContextCommand({
				...input,
				command: 'daemon',
				positionals: ['start'],
				values: { context: name },
			}),
			0,
		)
		assert.deepEqual(
			systemd.calls.find((call) => call[2] === 'start'),
			['systemctl', '--user', 'start', `kody-daemon-${replacement}.service`],
		)
		assert.equal(serviceCommands.localContextId(apiUrl, old), old)
		assert.equal(keystore.readStoredContext(apiUrl, old)?.name, name)
		assert.ok(
			existsSync(
				service.servicePaths({ apiUrl, ecid: old, manager: 'systemd' })
					.unitPath,
			),
		)
	}
})

test('uninstalling a revoked context removes its local key instead of offering to revoke it', async () => {
	const ecid = 'ec_uninstall_revoked'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const systemd = fakeSystemd({ active: false, enabled: false, linger: 'yes' })
	const written: Array<string> = []
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: (text: string) => {
			written.push(text)
		},
		platform: 'linux' as const,
		isRoot: false,
		entryPath: entry,
		tmpDir: null,
		run: systemd.run,
		startupWaitMs: 0,
		confirm: async () => assert.fail('must not ask to revoke again'),
	}
	await serviceCommands.installDaemonService(env, { ecid })
	service.markContextGoneForGood(apiUrl, ecid, 'revoked')
	await serviceCommands.runDaemonServiceCommand(env, {
		sub: 'uninstall',
		context: ecid,
		revoke: async () => assert.fail('must not revoke again'),
	})
	assert.ok(!serviceCommands.storedContextIds(apiUrl).includes(ecid))
	assert.match(written.join(''), /can never connect again/)
})

test('the file wrapping key is 600 and replaces a passphrase without a passphrase in the service', async () => {
	const ecid = 'ec_filekey'
	const passphrase = keystore.resolveWrappingKey({
		ecid,
		create: true,
		env: { KODY_CONTEXT_KEY_PASSPHRASE: 'correct horse battery staple' },
	})
	const privateJwk = await storeContext(ecid, passphrase)
	await keystore.rewrapContextKey({
		apiUrl,
		ecid,
		from: passphrase,
		to: keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	})
	const keyPath = keystore.fileWrappingKeyPath(apiUrl, ecid)
	// Windows has no POSIX mode bits; the file inherits the profile ACL.
	if (process.platform !== 'win32') {
		assert.equal(statSync(keyPath).mode & 0o777, 0o600)
	}
	assert.equal(keystore.storedKeyWrap(apiUrl, ecid), 'file')
	const loaded = await keystore.loadContext({
		apiUrl,
		ecid,
		wrapping: keystore.wrappingKeyForStoredContext({ apiUrl, ecid, env: {} }),
	})
	assert.deepEqual(loaded.privateJwk, privateJwk)
	await assert.rejects(
		keystore
			.fileWrappingKey({ apiUrl, ecid: 'ec_nofile', create: false })
			.key(Buffer.alloc(16)),
		/file key for this execution context is missing/,
	)
})

async function daemonInput(fetchFn: typeof fetch) {
	const { privateKeyJwk } = await generateContextKey()
	const lines: Array<string> = []
	return {
		lines,
		input: {
			apiUrl,
			ecid: 'ec_test',
			privateKey: await importContextKey(privateKeyJwk),
			serverKeys: [],
			client: { name: 'kody-cli', version: '0.0.0' },
			capabilities: {},
			execute: async () => ({ isError: false }),
			log: (line: string) => lines.push(line),
			fetchFn,
		},
	}
}

test('a revoked or deleted context stops for good instead of reconnecting forever', async () => {
	for (const [status, reason] of [
		[403, 'revoked'],
		[401, 'unknown_context'],
	] as const) {
		let calls = 0
		const { input, lines } = await daemonInput((async () => {
			calls += 1
			return Response.json(
				{
					error: {
						code: 'unauthorized',
						message: `Refused (${reason}).`,
						details: { reason },
					},
				},
				{ status },
			)
		}) as typeof fetch)
		const started = Date.now()
		assert.equal(await runDaemon(input), reason)
		assert.equal(calls, 1, 'no retry after a permanent refusal')
		assert.ok(Date.now() - started < 1000)
		assert.match(lines.join('\n'), /Stopping for good/)
	}
	let calls = 0
	const abort = new AbortController()
	const { input } = await daemonInput((async () => {
		calls += 1
		if (calls === 2) abort.abort()
		return Response.json(
			{ error: { code: 'unavailable', message: 'down' } },
			{ status: 503 },
		)
	}) as typeof fetch)
	setTimeout(() => abort.abort(), 4000)
	assert.equal(await runDaemon({ ...input, signal: abort.signal }), 'shutdown')
	assert.ok(calls >= 1, 'a transient failure is retried until stopped')
})

test('a drained daemon does not connect again', async () => {
	const drain = new AbortController()
	drain.abort()
	let calls = 0
	const { input } = await daemonInput((async () => {
		calls += 1
		return Response.json({})
	}) as typeof fetch)
	assert.equal(
		await runDaemon({ ...input, drainSignal: drain.signal }),
		'shutdown',
	)
	assert.equal(calls, 0)
})

test('service units carry no --max-concurrent: Kody sets the run limit', () => {
	for (const manager of ['systemd', 'launchd', 'taskscheduler'] as const) {
		const text =
			manager === 'systemd'
				? service.systemdUnit(unitInput(manager))
				: manager === 'launchd'
					? service.launchdPlist(unitInput(manager))
					: service.taskSchedulerScript(unitInput(manager))
		assert.doesNotMatch(text, /max-concurrent/, manager)
	}
})

test('a passphrase context refuses --key-storage keyring for a service', async () => {
	const ecid = 'ec_passkeyring'
	await storeContext(
		ecid,
		keystore.resolveWrappingKey({
			ecid,
			create: true,
			env: { KODY_CONTEXT_KEY_PASSPHRASE: 'correct horse battery staple' },
		}),
	)
	await assert.rejects(
		serviceCommands.installDaemonService(
			{
				apiUrl,
				clientVersion: '1.2.3',
				write: () => {},
				platform: 'linux',
				isRoot: false,
				entryPath: entry,
				tmpDir: null,
				run: () => assert.fail('must not touch systemctl'),
			},
			{ ecid, keyStorage: 'keyring' },
		),
		/passphrase-protected context[\s\S]*--key-storage file/,
	)
})

test('daemon health exits 0 only while the running daemon is connected and heard Kody lately', async () => {
	const ecid = 'ec_health'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const out: Array<string> = []
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: (text: string) => out.push(text),
		platform: 'linux' as const,
		isRoot: false,
		tmpDir: null,
		json: true,
	}
	const health = async (maxAge?: string) => {
		out.length = 0
		const code = await serviceCommands.runDaemonServiceCommand(env, {
			sub: 'health',
			context: ecid,
			...(maxAge ? { maxAge } : {}),
			revoke: async () => {},
		})
		return { code, body: JSON.parse(out.join('')) }
	}
	assert.deepEqual(
		await health().then(({ code, body }) => [code, body.reason]),
		[1, 'not-running'],
	)

	const { statePath } = service.servicePaths({
		apiUrl,
		ecid,
		manager: service.serviceManagerFor() ?? 'systemd',
	})
	const startedAt = new Date(Date.now() - 3_600_000).toISOString()
	const held = runnerLock.acquireRunnerLock(runnerLock.lockPathFor(statePath), {
		version: '1.2.3',
		launcher: 'terminal',
		startedAt,
	})
	assert.ok(held.ok)
	const write = (connected: boolean, heardMsAgo: number) =>
		service.writeJson(statePath, {
			pid: process.pid,
			version: '1.2.3',
			service: null,
			startedAt,
			connection: {
				connected,
				since: startedAt,
				lastHeardAt: new Date(Date.now() - heardMsAgo).toISOString(),
				updatedAt: new Date().toISOString(),
			},
		})
	try {
		write(true, 10_000)
		const ok = await health()
		assert.equal(ok.code, 0)
		assert.equal(ok.body.healthy, true)
		assert.equal(ok.body.connected, true)
		assert.equal(ok.body.ecid, ecid)
		assert.ok(ok.body.lastHeartbeatAgeSeconds >= 10)
		assert.ok('lastError' in ok.body.autoUpdate)
		assert.deepEqual(
			await health('5').then(({ code, body }) => [code, body.reason]),
			[1, 'heartbeat-stale'],
		)

		write(false, 600_000)
		assert.deepEqual(
			await health().then(({ code, body }) => [code, body.reason]),
			[1, 'disconnected'],
		)
		out.length = 0
		const statusCode = await serviceCommands.runDaemonServiceCommand(env, {
			sub: 'status',
			context: ecid,
			revoke: async () => {},
		})
		const status = JSON.parse(out.join(''))
		assert.equal(status.health.reason, 'disconnected')
		assert.equal(statusCode, 1)
		await assert.rejects(health('soon'), /--max-age needs a number/)
	} finally {
		if (held.ok) held.release()
	}
})

test('launchd install waits for bootout unload and retries transient bootstrap errors', async () => {
	const ecid = 'ec_launchd_race_ok'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const calls: Array<Call> = []
	let loaded = true
	let unloadPollsRemaining = 0
	let transientBootstrapFailures = 2
	const run: CommandRunner = (command, args) => {
		calls.push([command, ...args])
		if (args[0] === 'bootout') {
			unloadPollsRemaining = 2
			return { ok: true, stdout: '', stderr: '' }
		}
		if (args[0] === 'print') {
			if (unloadPollsRemaining > 0) {
				unloadPollsRemaining--
				if (unloadPollsRemaining === 0) loaded = false
				return { ok: true, stdout: 'state = running\npid = 493\n', stderr: '' }
			}
			return loaded
				? { ok: true, stdout: 'state = running\npid = 510\n', stderr: '' }
				: { ok: false, stdout: '', stderr: 'Could not find service' }
		}
		if (args[0] === 'bootstrap') {
			if (transientBootstrapFailures > 0) {
				transientBootstrapFailures--
				return {
					ok: false,
					stdout: '',
					stderr:
						transientBootstrapFailures === 1
							? 'Bootstrap failed: 5: Input/output error'
							: 'Bootstrap failed: 37: Operation already in progress',
				}
			}
			loaded = true
			return { ok: true, stdout: '', stderr: '' }
		}
		return { ok: true, stdout: '', stderr: '' }
	}
	const paths = service.servicePaths({ apiUrl, ecid, manager: 'launchd' })
	mkdirSync(dirname(paths.unitPath), { recursive: true })
	writeFileSync(paths.unitPath, '<plist>old</plist>')
	const lines: Array<string> = []
	const delays: Array<number> = []
	const status = await serviceCommands.installDaemonService(
		{
			apiUrl,
			clientVersion: '1.2.3',
			write: (text) => lines.push(text),
			platform: 'darwin',
			isRoot: false,
			entryPath: entry,
			tmpDir: null,
			run,
			startupWaitMs: 0,
			delay: async (ms) => {
				delays.push(ms)
			},
		},
		{ ecid },
	)
	const verbs = calls.map((c) => c[1])
	const bootoutIndex = verbs.indexOf('bootout')
	const firstBootstrapIndex = verbs.indexOf('bootstrap')
	assert.ok(bootoutIndex >= 0, 'ran bootout')
	assert.ok(firstBootstrapIndex > bootoutIndex, 'bootstrapped after bootout')
	assert.ok(
		verbs.slice(bootoutIndex + 1, firstBootstrapIndex).includes('print'),
		'polled launchctl print between bootout and bootstrap',
	)
	assert.equal(
		verbs.filter((v) => v === 'bootstrap').length,
		3,
		'retried transient bootstrap failures until success',
	)
	assert.ok(delays.length >= 3)
	assert.equal(status.ok, true)
	assert.equal(status.running, true)
	assert.match(lines.join(''), /Restarted it onto this version\./)
	assert.doesNotMatch(lines.join(''), /launchctl bootstrap failed/)
})

test('launchd install reports failure clearly when bootstrap fails after bootout', async () => {
	const ecid = 'ec_launchd_race_fail'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const calls: Array<Call> = []
	let loaded = true
	const run: CommandRunner = (command, args) => {
		calls.push([command, ...args])
		if (args[0] === 'bootout') {
			loaded = false
			return { ok: true, stdout: '', stderr: '' }
		}
		if (args[0] === 'print') {
			return loaded
				? { ok: true, stdout: 'state = running\npid = 493\n', stderr: '' }
				: { ok: false, stdout: '', stderr: 'Could not find service' }
		}
		if (args[0] === 'bootstrap') {
			return {
				ok: false,
				stdout: '',
				stderr: 'Bootstrap failed: 5: Input/output error',
			}
		}
		return { ok: true, stdout: '', stderr: '' }
	}
	const paths = service.servicePaths({ apiUrl, ecid, manager: 'launchd' })
	mkdirSync(dirname(paths.unitPath), { recursive: true })
	writeFileSync(paths.unitPath, '<plist>old</plist>')
	const lines: Array<string> = []
	const status = await serviceCommands.installDaemonService(
		{
			apiUrl,
			clientVersion: '1.2.3',
			write: (text) => lines.push(text),
			platform: 'darwin',
			isRoot: false,
			entryPath: entry,
			tmpDir: null,
			run,
			startupWaitMs: 5_000,
			delay: async () => {},
		},
		{ ecid },
	)
	const output = lines.join('')
	assert.equal(
		calls.filter((c) => c[1] === 'bootstrap').length,
		6,
		'tried initial bootstrap plus 5 bounded retries',
	)
	assert.equal(status.ok, false)
	assert.equal(status.started, false)
	assert.equal(status.running, false)
	assert.equal(status.enabled, true)
	assert.match(output, /launchctl bootstrap failed.*Input\/output error/)
	assert.match(
		output,
		/The service was not loaded or started\. Run `kody daemon install` to retry\./,
	)
	assert.doesNotMatch(output, /Over SSH with nobody logged in at the Mac/)
	assert.doesNotMatch(output, /Restarted it onto this version/)
	assert.ok(status.problems.some((p) => p.code === 'not-loaded'))
	assert.ok(!status.problems.some((p) => p.code === 'not-enabled'))
})

test('launchd install keeps the SSH explanation when no GUI session exists', async () => {
	const ecid = 'ec_launchd_no_gui'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const calls: Array<Call> = []
	const run: CommandRunner = (command, args) => {
		calls.push([command, ...args])
		if (args[0] === 'print') {
			return { ok: false, stdout: '', stderr: 'Could not find domain' }
		}
		if (args[0] === 'bootstrap') {
			return {
				ok: false,
				stdout: '',
				stderr:
					'Bootstrap failed: 125: Domain does not support specified action',
			}
		}
		return { ok: true, stdout: '', stderr: '' }
	}
	const lines: Array<string> = []
	const status = await serviceCommands.installDaemonService(
		{
			apiUrl,
			clientVersion: '1.2.3',
			write: (text) => lines.push(text),
			platform: 'darwin',
			isRoot: false,
			entryPath: entry,
			tmpDir: null,
			run,
			startupWaitMs: 0,
			delay: async () => {},
		},
		{ ecid },
	)
	const output = lines.join('')
	assert.equal(
		calls.filter((c) => c[1] === 'bootstrap').length,
		1,
		'does not retry non-transient error 125',
	)
	assert.equal(status.ok, false)
	assert.match(output, /Over SSH with nobody logged in at the Mac/)
	assert.match(output, /kody daemon install/)
	assert.doesNotMatch(output, /Restarted it onto this version/)
})

test('launchd restart and start bootstrap an installed-but-unloaded service', async () => {
	const ecid = 'ec_launchd_restart_unloaded'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const paths = service.servicePaths({ apiUrl, ecid, manager: 'launchd' })
	mkdirSync(dirname(paths.unitPath), { recursive: true })
	writeFileSync(paths.unitPath, '<plist>installed</plist>')
	let loaded = false
	const calls: Array<Call> = []
	const run: CommandRunner = (command, args) => {
		calls.push([command, ...args])
		if (args[0] === 'kickstart') {
			return loaded
				? { ok: true, stdout: '', stderr: '' }
				: { ok: false, stdout: '', stderr: 'Could not find service' }
		}
		if (args[0] === 'print') {
			return loaded
				? { ok: true, stdout: 'state = running\npid = 700\n', stderr: '' }
				: { ok: false, stdout: '', stderr: 'Could not find service' }
		}
		if (args[0] === 'bootstrap') {
			loaded = true
			return { ok: true, stdout: '', stderr: '' }
		}
		return { ok: true, stdout: '', stderr: '' }
	}
	const env = {
		apiUrl,
		clientVersion: '1.2.3',
		write: () => {},
		platform: 'darwin' as const,
		isRoot: false,
		entryPath: entry,
		tmpDir: null,
		run,
		startupWaitMs: 0,
		delay: async () => {},
	}
	const restartCode = await serviceCommands.runDaemonServiceCommand(env, {
		sub: 'restart',
		context: ecid,
		revoke: async () => {},
	})
	assert.equal(restartCode, 0)
	assert.ok(calls.some((c) => c[1] === 'enable'))
	assert.ok(calls.some((c) => c[1] === 'bootstrap' && c[3] === paths.unitPath))

	loaded = false
	calls.length = 0
	const startCode = await serviceCommands.runDaemonServiceCommand(env, {
		sub: 'start',
		context: ecid,
		revoke: async () => {},
	})
	assert.equal(startCode, 0)
	assert.ok(calls.some((c) => c[1] === 'bootstrap' && c[3] === paths.unitPath))
})

test('launchd status distinguishes installed-but-not-loaded from disabled', () => {
	const ecid = 'ec_launchd_status'
	const paths = service.servicePaths({ apiUrl, ecid, manager: 'launchd' })
	const unit = service.launchdPlist({ ...unitInput('launchd', ecid), paths })

	const unloaded = service.serviceStatus({
		apiUrl,
		ecid,
		cliVersion: '1.2.3',
		platform: 'darwin',
		isRoot: false,
		tmpDir: null,
		expectedUnit: unit,
		readText: (path) => (path === paths.unitPath ? unit : null),
		run: (_command, args) => {
			if (args[0] === 'print')
				return { ok: false, stdout: '', stderr: 'Could not find service' }
			if (args[0] === 'print-disabled')
				return {
					ok: true,
					stdout: `"codes.kody.daemon.${ecid}" => enabled\n`,
					stderr: '',
				}
			return { ok: true, stdout: '', stderr: '' }
		},
	})
	assert.equal(unloaded.enabled, true)
	assert.equal(unloaded.running, false)
	assert.deepEqual(
		unloaded.problems.map((p) => p.code),
		['not-loaded', 'not-running'],
	)
	const notLoadedProblem = unloaded.problems.find(
		(p) => p.code === 'not-loaded',
	)
	assert.match(notLoadedProblem?.fix ?? '', /kody daemon restart/)
	assert.match(notLoadedProblem?.fix ?? '', /kody daemon install/)
	assert.match(
		service.formatServiceStatus(unloaded),
		/Status: not loaded in launchd/,
	)

	const disabled = service.serviceStatus({
		apiUrl,
		ecid,
		cliVersion: '1.2.3',
		platform: 'darwin',
		isRoot: false,
		tmpDir: null,
		expectedUnit: unit,
		readText: (path) => (path === paths.unitPath ? unit : null),
		run: (_command, args) => {
			if (args[0] === 'print')
				return { ok: false, stdout: '', stderr: 'Could not find service' }
			if (args[0] === 'print-disabled')
				return {
					ok: true,
					stdout: `"codes.kody.daemon.${ecid}" => disabled\n`,
					stderr: '',
				}
			return { ok: true, stdout: '', stderr: '' }
		},
	})
	assert.equal(disabled.enabled, false)
	assert.deepEqual(
		disabled.problems.map((p) => p.code),
		['not-enabled', 'not-running'],
	)

	const unreachable = service.serviceStatus({
		apiUrl,
		ecid,
		cliVersion: '1.2.3',
		platform: 'darwin',
		isRoot: false,
		tmpDir: null,
		expectedUnit: unit,
		readText: (path) => (path === paths.unitPath ? unit : null),
		run: () => ({ ok: false, stdout: '', stderr: 'Could not find domain' }),
	})
	assert.equal(unreachable.enabled, null)
	assert.deepEqual(
		unreachable.problems.map((p) => p.code),
		['user-manager-unavailable'],
	)
})

test('daemon env set reports failure instead of restarted when launchd bootstrap fails', async () => {
	const ecid = 'ec_launchd_env_fail'
	await storeContext(
		ecid,
		keystore.fileWrappingKey({ apiUrl, ecid, create: true }),
	)
	const paths = service.servicePaths({ apiUrl, ecid, manager: 'launchd' })
	mkdirSync(dirname(paths.unitPath), { recursive: true })
	writeFileSync(
		paths.unitPath,
		service.launchdPlist({ ...unitInput('launchd', ecid), paths }),
	)
	let loaded = true
	const run: CommandRunner = (_command, args) => {
		if (args[0] === 'bootout') {
			loaded = false
			return { ok: true, stdout: '', stderr: '' }
		}
		if (args[0] === 'print') {
			return loaded
				? { ok: true, stdout: 'state = running\npid = 493\n', stderr: '' }
				: { ok: false, stdout: '', stderr: 'Could not find service' }
		}
		if (args[0] === 'bootstrap') {
			return {
				ok: false,
				stdout: '',
				stderr: 'Bootstrap failed: 5: Input/output error',
			}
		}
		return { ok: true, stdout: '', stderr: '' }
	}
	const lines: Array<string> = []
	const code = await serviceCommands.runDaemonEnvCommand(
		{
			apiUrl,
			clientVersion: '1.2.3',
			write: (text) => lines.push(text),
			platform: 'darwin',
			isRoot: false,
			entryPath: entry,
			tmpDir: null,
			run,
			startupWaitMs: 0,
			delay: async () => {},
		},
		{ action: 'set', args: ['MY_FLAG=1'], context: ecid },
	)
	assert.equal(code, 1)
	const output = lines.join('')
	assert.match(
		output,
		/could not load the daemon service\. Run: kody daemon install/,
	)
	assert.doesNotMatch(output, /restarted the daemon so it uses it/)
})
