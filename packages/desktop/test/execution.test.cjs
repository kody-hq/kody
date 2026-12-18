const assert = require('node:assert/strict')
const { test } = require('node:test')
const { DesktopExecution } = require('../execution.cjs')
function fixture(saved = {}, { approveSignIn, login } = {}) {
	let state = { ecid: null, enabled: false, ...saved }
	let viewer = { username: 'jane', email: 'jane@example.com', orgSlug: 'jane' }
	let identity = {
		user: { email: viewer.email },
		org: 'jane',
		scope: ['execution_context:create'],
		credential: { source: 'login' },
	}
	const calls = []
	// `kody daemon status --json`: nothing installed by the CLI by default.
	let machine = { installed: false, contexts: [], runner: null }
	const runner = {
		daemon: null,
		async command(args, options) {
			if (args[0] === 'daemon' && args[1] === 'status')
				return JSON.stringify(machine)
			calls.push(args)
			if (args[0] === 'login') return login ? login(args, options) : ''
			if (args[0] === 'whoami') return JSON.stringify(identity)
			if (args[1] === 'register') return JSON.stringify({ ecid: 'ec_test' })
			if (args[1] === 'list')
				return JSON.stringify({
					contexts: [
						{
							id: 'ec_old',
							name: 'old-laptop',
							operator: { handle: 'jane' },
							ownerOrg: { slug: 'jane' },
							status: 'offline',
						},
					],
				})
			if (args[0] === 'daemon') return '{"ok":true}'
			throw new Error('Unexpected command')
		},
		start(id) {
			calls.push(['start', id])
			this.daemon = {}
		},
		async stop() {
			calls.push(['stop'])
			this.daemon = null
		},
	}
	const execution = new DesktopExecution({
		runner,
		read: () => state,
		write: (next) => {
			state = next
		},
		viewer: async () => viewer,
		hostname: 'My-Mac.local',
		platform: 'darwin',
		approveSignIn,
	})
	return {
		execution,
		runner,
		calls,
		state: () => state,
		viewer: (next) => {
			viewer = next
		},
		identity: (next) => {
			identity = { ...identity, ...next }
		},
		machine: (next) => {
			machine = { ...machine, ...next }
			execution.machineReadAt = 0
		},
	}
}
test('status never opens CLI login, and unsigned callers cannot register', async () => {
	const f = fixture()
	await f.execution.request('state')
	assert.deepEqual(f.calls, [])
	await assert.rejects(f.execution.request('connect', 'mac'), /Sign in/)
	f.viewer(null)
	await assert.rejects(f.execution.request('sign-in'), /Sign in to Kody/)
	assert.deepEqual(f.calls, [])
})
test('fixed registration uses the verified personal workspace and retries without duplicate contexts', async () => {
	const f = fixture()
	await f.execution.request('sign-in')
	await f.execution.request('connect', 'build-box')
	await f.execution.request('connect', 'build-box')
	assert.equal(f.calls.filter((args) => args[1] === 'register').length, 1)
	assert.deepEqual(
		f.calls.find((args) => args[1] === 'register'),
		['context', 'register', '--org', 'jane', '--name', 'build-box', '--json'],
	)
	assert.equal(f.state().name, 'build-box')
	assert.equal(f.state().enabled, true)
	await f.execution.request('complete')
	assert.deepEqual(f.state().onboardingSeen, ['jane'])
	await f.execution.request('stop')
	assert.equal(f.runner.daemon, null)
	assert.equal(f.state().enabled, false)
	await f.execution.request('start')
	assert.ok(f.runner.daemon)
})
test('CLI account mismatch and shadowing tokens fail before any registration', async () => {
	for (const identity of [
		{ user: { email: 'other@example.com' } },
		{ org: 'other' },
		{ credential: { source: 'stored-api-token' } },
	]) {
		const f = fixture()
		f.identity(identity)
		await assert.rejects(f.execution.request('sign-in'), /does not match/)
		assert.equal(f.state().ecid, null)
	}
})
test('account changes preserve the signed-in owner’s runner without exposing or mutating its registration', async () => {
	const f = fixture({
		ecid: 'ec_private',
		enabled: true,
		owner: { username: 'jane', orgSlug: 'jane' },
	})
	await f.execution.request('state')
	assert.ok(f.runner.daemon)
	const other = { username: 'sam', email: 'sam@example.com', orgSlug: 'sam' }
	f.viewer({ ...other, backgroundAccounts: ['jane'] })
	const result = await f.execution.request('state')
	assert.equal(result.contextId, null)
	assert.equal(result.blocked, true)
	assert.ok(f.runner.daemon)
	await assert.rejects(f.execution.request('start'), /another workspace/)
	assert.equal(f.state().ecid, 'ec_private')
	f.viewer(other)
	await f.execution.request('state')
	assert.equal(f.runner.daemon, null)
})
test('legacy registrations require verified server ownership before adoption', async () => {
	const f = fixture({ ecid: 'ec_old', enabled: true })
	assert.equal((await f.execution.request('state')).needsVerification, true)
	assert.equal(f.runner.daemon, null)
	await f.execution.request('sign-in')
	assert.deepEqual(f.state().owner, { username: 'jane', orgSlug: 'jane' })
	assert.equal(f.state().name, 'old-laptop')
	const other = fixture({ ecid: 'ec_someone_else', enabled: true })
	await assert.rejects(other.execution.request('sign-in'), /does not belong/)
	assert.equal(other.state().owner, undefined)
})
test('invalid names and unknown actions cannot become CLI arguments', async () => {
	const f = fixture()
	await f.execution.request('sign-in')
	for (const name of [
		'--help',
		'hello;rm',
		'Uppercase',
		{},
		'',
		'x'.repeat(64),
	])
		await assert.rejects(f.execution.request('connect', name), /machine name/)
	await assert.rejects(
		f.execution.request('execute', ['anything']),
		/Unknown machine action/,
	)
	assert.equal(
		f.calls.some((args) => args[1] === 'register'),
		false,
	)
})
test('onboarding dismissal survives without registering or granting access', async () => {
	const f = fixture()
	await f.execution.request('dismiss')
	assert.equal((await f.execution.request('state')).onboardingSeen, true)
	assert.equal(f.state().ecid, null)
	assert.deepEqual(f.calls, [])
})
test('concurrent registration is rejected, including requests waiting on viewer verification', async () => {
	const f = fixture()
	await f.execution.request('sign-in')
	let finish
	f.runner.command = () =>
		new Promise((resolve) => {
			finish = resolve
		})
	const pending = f.execution.request('connect', 'mac')
	await new Promise((resolve) => setImmediate(resolve))
	await assert.rejects(f.execution.request('connect', 'mac'), /already running/)
	finish(
		JSON.stringify({
			user: { email: 'other@example.com' },
			scope: ['execution_context:create'],
			org: 'jane',
			credential: { source: 'login' },
		}),
	)
	await assert.rejects(pending, /does not match/)
})

test('forget stops execution and clears only this app selection, including a previous account or legacy setup', async () => {
	const f = fixture({
		ecid: 'ec_private',
		enabled: true,
		owner: { username: 'other', orgSlug: 'other' },
		onboardingSeen: ['other'],
	})
	f.runner.daemon = {}
	const result = await f.execution.request('forget')
	assert.equal(f.runner.daemon, null)
	assert.equal(result.hasSetup, false)
	assert.equal(result.onboardingSeen, true)
	assert.equal(f.state().ecid, null)
	assert.deepEqual(f.calls, [['stop']])
	assert.deepEqual(f.state().onboardingSeen, ['other', 'jane'])
	await assert.rejects(f.execution.request('connect', 'mac'), /Sign in/)
})

test('account changes during browser login never authorize registration', async () => {
	const f = fixture()
	const command = f.runner.command.bind(f.runner)
	f.runner.command = async (args) => {
		const result = await command(args)
		if (args[0] === 'login')
			f.viewer({ username: 'sam', email: 'sam@example.com', orgSlug: 'sam' })
		return result
	}
	await assert.rejects(f.execution.request('sign-in'), /account changed/)
	assert.equal(f.execution.authorized, null)
	assert.equal(f.state().ecid, null)
	assert.equal(
		f.calls.some((args) => args[0] === 'whoami'),
		false,
	)
})

test('Windows sets up and runs the local runtime; unknown platforms refuse', async () => {
	const f = fixture()
	f.execution.platform = 'win32'
	assert.equal((await f.execution.request('state')).supported, true)
	await f.execution.request('sign-in')
	await f.execution.request('connect', 'build-box')
	assert.ok(f.runner.daemon)
	await f.execution.request('stop')
	assert.equal(f.runner.daemon, null)
	const other = fixture()
	other.execution.platform = 'freebsd'
	assert.equal((await other.execution.request('state')).supported, false)
	await assert.rejects(
		other.execution.request('sign-in'),
		/not available on this platform/,
	)
	assert.deepEqual(other.calls, [])
})

test('host commands require native confirmation and verified ownership, and status combines local and server grants', async () => {
	const f = fixture({
		ecid: 'ec_test',
		enabled: false,
		owner: { username: 'jane', orgSlug: 'jane' },
	})
	let enabled = false
	f.runner.command = async (args) => {
		if (args[0] === 'daemon') return '{}'
		f.calls.push(args)
		if (args[2] === 'on') enabled = true
		if (args[2] === 'off') enabled = false
		return JSON.stringify({
			local: { enabled },
			contexts: [{ commands: { enabled } }],
		})
	}
	await f.execution.request('commands-on')
	assert.equal(enabled, false)
	assert.deepEqual(f.calls, [])
	f.execution.confirmCommands = async () => true
	assert.equal((await f.execution.request('commands-on')).commandsEnabled, true)
	assert.deepEqual(f.calls[0], [
		'context',
		'commands',
		'on',
		'--context',
		'ec_test',
		'--json',
	])
	assert.equal(
		(await f.execution.request('commands-off')).commandsEnabled,
		false,
	)
	f.viewer({ username: 'sam', email: 'sam@example.com', orgSlug: 'sam' })
	await assert.rejects(f.execution.request('commands-on'), /another workspace/)
})

test('host command status polls reuse a recent read; on/off and account changes read fresh', async () => {
	const f = fixture({
		ecid: 'ec_test',
		enabled: false,
		owner: { username: 'jane', orgSlug: 'jane' },
	})
	f.execution.confirmCommands = async () => true
	let enabled = false
	const statusReads = () =>
		f.calls.filter((args) => args[1] === 'commands' && args[2] === 'status')
			.length
	f.runner.command = async (args) => {
		if (args[0] === 'daemon') return '{}'
		f.calls.push(args)
		if (args[2] === 'on') enabled = true
		return JSON.stringify({
			local: { enabled },
			contexts: [{ commands: { enabled } }],
		})
	}
	await f.execution.request('commands-status')
	await f.execution.request('commands-status')
	assert.equal(statusReads(), 1)
	assert.equal((await f.execution.request('commands-on')).commandsEnabled, true)
	assert.equal(statusReads(), 2)
	await f.execution.request('commands-status')
	assert.equal(statusReads(), 2)
	f.execution.commandsReadAt = Date.now() - 61_000
	await f.execution.request('commands-status')
	assert.equal(statusReads(), 3)
	f.viewer({ username: 'sam', email: 'sam@example.com', orgSlug: 'jane' })
	await assert.rejects(f.execution.request('commands-status'))
	assert.equal(statusReads(), 3)
})

test('an existing CLI registration and service are adopted, not duplicated', async () => {
	const f = fixture()
	f.machine({
		ecid: 'ec_old',
		contextName: 'old-laptop',
		contexts: [{ ecid: 'ec_old', name: 'old-laptop' }],
		installed: true,
		running: true,
		manager: 'launchd',
		runningVersion: '3.17.0',
		autoUpdate: { enabled: true },
	})
	const before = await f.execution.request('state')
	assert.deepEqual(before.existingContext, {
		id: 'ec_old',
		name: 'old-laptop',
	})
	assert.equal(before.autoUpdate, true)
	await f.execution.request('sign-in')
	const result = await f.execution.request('connect', 'old-laptop')
	assert.equal(
		f.calls.some((args) => args[1] === 'register'),
		false,
	)
	assert.equal(f.state().ecid, 'ec_old')
	assert.deepEqual(f.state().owner, { username: 'jane', orgSlug: 'jane' })
	assert.equal(f.runner.daemon, null)
	assert.equal(result.running, true)
	assert.equal(result.runner.mode, 'service')
	assert.match(result.runner.label, /launchd.*3\.17\.0/)
	await f.execution.request('stop')
	assert.deepEqual(f.calls.at(-1), [
		'daemon',
		'stop',
		'--context',
		'ec_old',
		'--json',
	])
	f.machine({ running: false })
	await f.execution.request('start')
	assert.deepEqual(f.calls.at(-1), [
		'daemon',
		'start',
		'--context',
		'ec_old',
		'--json',
	])
	f.machine({ running: true })
	await f.execution.request('restart')
	assert.deepEqual(f.calls.at(-1), ['daemon', 'restart', '--context', 'ec_old'])
	assert.equal(f.runner.daemon, null)
})
test('an existing CLI registration of another account is never adopted or duplicated', async () => {
	const f = fixture()
	f.machine({ contexts: [{ ecid: 'ec_theirs', name: 'shared-mac' }] })
	await f.execution.request('sign-in')
	await assert.rejects(
		f.execution.request('connect', 'mac'),
		/already registered as shared-mac/,
	)
	assert.equal(f.state().ecid, null)
	assert.equal(
		f.calls.some((args) => args[1] === 'register'),
		false,
	)
})
test('a daemon that already holds the runner lock keeps the app from starting a second one', async () => {
	const f = fixture({
		ecid: 'ec_test',
		enabled: true,
		owner: { username: 'jane', orgSlug: 'jane' },
	})
	f.machine({
		ecid: 'ec_test',
		runner: {
			pid: 4242,
			version: '3.17.0',
			launcher: 'terminal',
			startedAt: '2026-10-31T00:00:00.000Z',
		},
	})
	const result = await f.execution.request('state')
	assert.equal(f.runner.daemon, null)
	assert.equal(result.running, true)
	assert.equal(result.runner.mode, 'external')
	assert.match(result.runner.label, /terminal \(pid 4242\), kody 3\.17\.0/)
	await assert.rejects(f.execution.request('restart'), /in a terminal/)
	f.machine({ runner: null })
	await f.execution.request('state')
	assert.ok(f.runner.daemon)
	assert.equal((await f.execution.request('state')).runner.mode, 'desktop')
})
function enabledFixture() {
	return fixture({
		ecid: 'ec_test',
		enabled: true,
		owner: { username: 'jane', orgSlug: 'jane' },
	})
}

for (const installed of [false, true]) {
	test(`overlapping cold probes show the first result without acting on it (service: ${installed})`, async () => {
		const f = enabledFixture()
		const first = Promise.withResolvers()
		const second = Promise.withResolvers()
		const bothStarted = Promise.withResolvers()
		let probes = 0
		f.runner.command = async () => {
			if (++probes === 1) return first.promise
			bothStarted.resolve()
			return probes === 2 ? second.promise : '{}'
		}
		const a = f.execution.request('state')
		const b = f.execution.request('state')
		await bothStarted.promise
		first.resolve(
			JSON.stringify({
				installed,
				running: installed,
				autoUpdate: { enabled: true },
			}),
		)
		const earlier = await a
		assert.equal(earlier.running, installed)
		assert.equal(earlier.autoUpdate, true)
		// Even a cache hit must wait for the second probe before auto-starting.
		const cached = await f.execution.request('state')
		assert.equal(cached.running, installed)
		assert.equal(probes, 2)
		assert.deepEqual(f.calls, [])
		second.resolve(
			JSON.stringify({
				installed: true,
				running: true,
				autoUpdate: { enabled: false },
			}),
		)
		const latest = await b
		assert.equal(latest.runner.mode, 'service')
		assert.equal(latest.autoUpdate, false)
		assert.deepEqual(f.calls, [])
	})
}

test('setup cannot record completion after a registered runner stops', async () => {
	const f = enabledFixture()
	f.runner.daemon = {}
	await f.execution.request('stop')
	await assert.rejects(f.execution.request('complete'), /Start the runner/)
	assert.equal(f.state().onboardingSeen, undefined)
})

test('a running CLI service can complete desktop setup', async () => {
	const f = enabledFixture()
	f.machine({ installed: true, running: true })
	await f.execution.request('state')
	await f.execution.request('complete')
	assert.deepEqual(f.state().onboardingSeen, ['jane'])
})

test('completion rechecks an externally stopped service despite a cached running status', async () => {
	const f = enabledFixture()
	f.machine({ installed: true, running: true })
	assert.equal((await f.execution.request('state')).running, true)
	f.machine({ running: false })
	f.execution.machineReadAt = Date.now()
	await assert.rejects(f.execution.request('complete'), /Start the runner/)
	assert.equal(f.state().onboardingSeen, undefined)
	assert.equal(f.execution.busy, false)
})

function holdFirstStatus(f) {
	const started = Promise.withResolvers()
	const response = Promise.withResolvers()
	const command = f.runner.command
	f.runner.command = (args) => {
		assert.deepEqual(args.slice(0, 2), ['daemon', 'status'])
		f.runner.command = command
		started.resolve()
		return response.promise
	}
	return {
		started: started.promise,
		release: (machine) => response.resolve(JSON.stringify(machine)),
	}
}

for (const action of ['start', 'stop', 'restart']) {
	test(`a newer poll supplies the runner mode for an overlapping ${action}`, async () => {
		const f = enabledFixture()
		const probe = holdFirstStatus(f)
		const pending = f.execution.request(action)
		await probe.started
		f.machine({ installed: true, running: action !== 'start' })
		await f.execution.request('state')
		probe.release({ installed: false, runner: null })
		await pending
		assert.deepEqual(f.calls, [
			[
				'daemon',
				action,
				'--context',
				'ec_test',
				...(action === 'restart' ? [] : ['--json']),
			],
		])
	})
	test(`${action} cannot act on a replaced registration`, async () => {
		const f = enabledFixture()
		const probe = holdFirstStatus(f)
		const pending = f.execution.request(action)
		await probe.started
		f.execution.write({ ...f.state(), ecid: 'ec_new' })
		probe.release({ installed: true, running: action !== 'start' })
		await assert.rejects(pending, /registration changed/)
		assert.deepEqual(f.calls, [])
		assert.equal(f.state().ecid, 'ec_new')
		assert.equal(f.execution.busy, false)
	})
}

test('a restart cannot start the old registration after waiting for stop', async () => {
	const f = enabledFixture()
	f.runner.daemon = {}
	const stop = f.runner.stop
	f.runner.stop = async () => {
		await stop.call(f.runner)
		f.execution.write({ ...f.state(), ecid: 'ec_new' })
	}
	await assert.rejects(f.execution.request('restart'), /registration changed/)
	assert.deepEqual(f.calls, [['stop']])
})

test('a desktop restart yields to a service that took over while stopping', async () => {
	const f = enabledFixture()
	f.runner.daemon = {}
	const stop = f.runner.stop
	f.runner.stop = async () => {
		await stop.call(f.runner)
		f.machine({ installed: true, running: true })
	}
	await f.execution.request('restart')
	assert.deepEqual(f.calls, [['stop']])
	assert.equal(f.runner.daemon, null)
})

test('a delayed status poll cannot restart a stopped runner or overwrite the final probe', async () => {
	const f = enabledFixture()
	f.runner.daemon = {}
	f.machine({ autoUpdate: { enabled: true } })
	const reading = Promise.withResolvers()
	const oldStatus = Promise.withResolvers()
	const command = f.runner.command
	f.runner.command = () => {
		f.runner.command = command
		reading.resolve()
		return oldStatus.promise
	}
	const pending = f.execution.request('state')
	await reading.promise
	const stopped = await f.execution.request('stop')
	assert.equal(stopped.running, false)
	oldStatus.resolve(
		JSON.stringify({ installed: false, autoUpdate: { enabled: false } }),
	)
	const late = await pending
	assert.equal(late.running, false)
	assert.equal(late.autoUpdate, true)
	assert.equal((await f.execution.request('state')).autoUpdate, true)
	assert.equal(f.state().enabled, false)
	assert.equal(f.runner.daemon, null)
	assert.deepEqual(f.calls, [['stop']])
})

for (const fails of [false, true]) {
	test(`stop waits for an automatic start that ${fails ? 'fails' : 'succeeds'}`, async () => {
		const f = enabledFixture()
		const starting = Promise.withResolvers()
		const finish = Promise.withResolvers()
		const start = f.runner.start.bind(f.runner)
		f.runner.start = async (ecid) => {
			starting.resolve()
			await finish.promise
			if (fails) throw new Error('Startup failed')
			start(ecid)
		}
		const poll = f.execution.request('state')
		await starting.promise
		const stop = f.execution.request('stop')
		await new Promise(setImmediate)
		finish.resolve()
		if (fails) await assert.rejects(poll, /Startup failed/)
		else await poll
		assert.equal((await stop).running, false)
		assert.equal(f.state().enabled, false)
		assert.equal(f.runner.daemon, null)
		assert.deepEqual(f.calls, fails ? [] : [['start', 'ec_test'], ['stop']])
	})
}

test('the auto-update switch is the shared CLI policy', async () => {
	const f = fixture()
	f.machine({ autoUpdate: { enabled: true } })
	await f.execution.request('auto-update-off')
	assert.deepEqual(f.calls.at(-1), ['daemon', 'auto-update', 'off', '--json'])
	await f.execution.request('auto-update-on')
	assert.deepEqual(f.calls.at(-1), ['daemon', 'auto-update', 'on', '--json'])
})

const authorize = `https://kody.codes/oauth/authorize?redirect_uri=${encodeURIComponent('http://127.0.0.1:41234/callback')}&state=s`
test('the shell approves the CLI sign-in instead of the CLI opening a browser', async () => {
	const approvals = []
	const f = fixture(
		{},
		{
			approveSignIn: async (url, signal) => {
				approvals.push(url)
				assert.equal(signal.aborted, false)
			},
			login: async (args, { onOutput, signal }) => {
				onOutput('Open this link in your browser to sign in to Kody:\n\n')
				onOutput(`Open this link…\n\n  ${authorize}\n`)
				onOutput(`Open this link…\n\n  ${authorize}\n\nWaiting…\n`)
				assert.equal(signal.aborted, false)
				return ''
			},
		},
	)
	await f.execution.request('sign-in')
	assert.deepEqual(f.calls[0], ['login', '--org', 'jane', '--no-browser'])
	assert.deepEqual(approvals, [authorize])
	assert.equal((await f.execution.request('state')).cliReady, true)
})
test('closing the approval window cancels the CLI login', async () => {
	let stopped
	const f = fixture(
		{},
		{
			approveSignIn: async () => {
				throw new Error('Sign-in was canceled. Try again.')
			},
			login: (args, { onOutput, signal }) =>
				new Promise((resolve, reject) => {
					signal.addEventListener('abort', () => {
						stopped = true
						reject(signal.reason)
					})
					onOutput(`  ${authorize}\n`)
				}),
		},
	)
	await assert.rejects(f.execution.request('sign-in'), /Sign-in was canceled/)
	assert.equal(stopped, true)
	assert.equal((await f.execution.request('state')).cliReady, false)
	assert.equal(
		f.calls.some((args) => args[0] === 'whoami'),
		false,
	)
})
test('a finished CLI login closes a still-open approval', async () => {
	let closed
	const f = fixture(
		{},
		{
			approveSignIn: (url, signal) =>
				new Promise((resolve) => {
					signal.addEventListener('abort', () => {
						closed = true
						resolve()
					})
				}),
			login: async (args, { onOutput }) => {
				onOutput(`  ${authorize}\n`)
				return ''
			},
		},
	)
	await f.execution.request('sign-in')
	assert.equal(closed, true)
})

test('independent status feedback never releases an active daemon action fence', async () => {
	const f = fixture()
	let release
	f.runner.command = () =>
		new Promise((resolve) => {
			release = resolve
		})
	const pending = f.execution.request('auto-update-on')
	await Promise.resolve()
	await Promise.resolve()
	assert.equal(f.execution.busy, true)
	f.execution.error = 'Status probe failed.'
	assert.equal(f.execution.busy, true)
	assert.equal(f.execution.error, 'Status probe failed.')
	await assert.rejects(
		f.execution.request('connect', 'laptop'),
		/already running/,
	)
	f.execution.error = null
	assert.equal(f.execution.busy, true)
	f.runner.command = async () => '{}'
	release('{}')
	await pending
	assert.equal(f.execution.busy, false)
	assert.equal(f.execution.error, null)
})
