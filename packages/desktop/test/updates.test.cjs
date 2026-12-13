const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { test } = require('node:test')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { setImmediate: nextTurn } = require('node:timers/promises')
const { isDebInstall, startUpdates, finishQuit } = require('../updates.cjs')

function setup({
	isPackaged = true,
	hasUpdateFeed = true,
	isMsix = false,
	isDeb = false,
	checkForUpdates,
} = {}) {
	const updater = new EventEmitter()
	let checks = 0
	let installs = 0
	let quits = 0
	let interval
	let milliseconds
	let changes = 0
	const messages = []
	updater.checkForUpdates = () => {
		checks++
		return (
			checkForUpdates?.() ??
			Promise.resolve({
				isUpdateAvailable: false,
				updateInfo: { version: '0.1.1' },
			})
		)
	}
	updater.quitAndInstall = () => {
		installs++
	}
	const updates = startUpdates({
		app: {
			isPackaged,
			quit: () => {
				quits++
			},
		},
		updater,
		hasUpdateFeed,
		isMsix,
		isDeb,
		dialog: {
			showMessageBox: async (options) => messages.push(options.message),
		},
		changed: () => {
			changes++
		},
		setIntervalFn: (callback, ms) => {
			interval = callback
			milliseconds = ms
			return { unref() {} }
		},
	})
	return {
		updates,
		updater,
		messages,
		tick: () => interval(),
		get milliseconds() {
			return milliseconds
		},
		get checks() {
			return checks
		},
		get quits() {
			return quits
		},
		get installs() {
			return installs
		},
		get changes() {
			return changes
		},
	}
}

test('development builds never contact the update feed', () => {
	const fixture = setup({ isPackaged: false })
	assert.equal(fixture.updates, null)
	assert.equal(fixture.checks, 0)
})

test('.deb installs never start electron-updater; AppImages do', () => {
	const deb = setup({ isDeb: true })
	assert.equal(deb.updates, null)
	assert.equal(deb.checks, 0)
	assert.notEqual(setup().updates, null)
	const resources = mkdtempSync(join(tmpdir(), 'kody-package-type-'))
	try {
		assert.equal(isDebInstall(resources), false)
		writeFileSync(join(resources, 'package-type'), 'deb')
		assert.equal(isDebInstall(resources), true)
	} finally {
		rmSync(resources, { recursive: true, force: true })
	}
})

test('downloads automatically, checks every five minutes, and leaves restart to app shutdown', async () => {
	const fixture = setup()
	await fixture.updates.check()
	assert.equal(fixture.checks, 1)
	assert.equal(fixture.milliseconds, 300_000)
	assert.equal(fixture.updater.autoDownload, true)
	assert.equal(fixture.updater.autoInstallOnAppQuit, true)
	assert.equal(fixture.updater.allowDowngrade, false)
	assert.equal(fixture.updates.install(), false)
	fixture.updater.emit('update-downloaded')
	assert.equal(fixture.changes, 1)
	assert.equal(fixture.installs, 0)
	assert.equal(fixture.updates.install(), true)
	assert.equal(fixture.installs, 1)
	fixture.tick()
	await fixture.updates.check()
	assert.equal(fixture.checks, 2)
})

test('an offline check retries on the next interval without interrupting the user', async () => {
	let failed = true
	const fixture = setup({
		checkForUpdates: () => {
			if (failed) throw new Error('Offline')
			return Promise.resolve({
				isUpdateAvailable: false,
				updateInfo: { version: '0.1.1' },
			})
		},
	})
	await nextTurn()
	assert.deepEqual(fixture.messages, [])
	failed = false
	fixture.tick()
	await nextTurn()
	assert.equal(fixture.checks, 2)
	assert.deepEqual(fixture.messages, [])
})

test('manual checks explain failures and current versions', async () => {
	const fixture = setup()
	await nextTurn()
	await fixture.updates.check()
	assert.deepEqual(fixture.messages, ['Kody is up to date.'])
	fixture.updater.checkForUpdates = async () => {
		throw new Error('Offline')
	}
	await fixture.updates.check()
	assert.match(fixture.messages[1], /Could not check/)
})

test('manual clicks joining the startup check get one current-version result', async () => {
	const startup = Promise.withResolvers()
	const fixture = setup({ checkForUpdates: () => startup.promise })
	await nextTurn()
	const clicks = [fixture.updates.check(), fixture.updates.check()]
	assert.deepEqual(fixture.messages, [])
	startup.resolve({ isUpdateAvailable: false })
	await Promise.all(clicks)
	assert.equal(fixture.checks, 1)
	assert.deepEqual(fixture.messages, ['Kody is up to date.'])

	fixture.tick()
	await nextTurn()
	assert.equal(fixture.checks, 2)
	assert.deepEqual(fixture.messages, ['Kody is up to date.'])
})

test('manual clicks joining a timed check get one failure result', async () => {
	let timed
	const fixture = setup({ checkForUpdates: () => timed?.promise })
	await nextTurn()
	timed = Promise.withResolvers()
	fixture.tick()
	await nextTurn()
	const clicks = [fixture.updates.check(), fixture.updates.check()]
	assert.deepEqual(fixture.messages, [])
	timed.reject(new Error('Offline'))
	await Promise.all(clicks)
	assert.equal(fixture.checks, 2)
	assert.deepEqual(fixture.messages, [
		'Could not check for updates. Try again later.',
	])
})

test('a downloaded update cannot install until the execution runner has stopped', async () => {
	let stop
	let installed = false
	const shutdown = finishQuit({
		restart: true,
		runner: {
			close: () =>
				new Promise((resolve) => {
					stop = resolve
				}),
		},
		updates: {
			install: () => {
				installed = true
				return true
			},
		},
		app: { quit: () => assert.fail('Update installer owns the final quit') },
	})
	await Promise.resolve()
	assert.equal(installed, false)
	stop()
	await shutdown
	assert.equal(installed, true)
})

test('runner shutdown failure never starts the installer', async () => {
	await assert.rejects(
		finishQuit({
			runner: {
				close: async () => {
					throw new Error('Runner still active')
				},
			},
			updates: { install: () => assert.fail('Must not replace a running app') },
			app: { quit: () => assert.fail('Must report the shutdown failure') },
		}),
		/Runner still active/,
	)
})

test('failed automatic downloads are handled and retried', async () => {
	let downloads = 0
	const fixture = setup({
		checkForUpdates: async () => ({
			updateInfo: { version: '0.1.2' },
			downloadPromise: Promise.resolve().then(() => {
				downloads++
				throw new Error('Interrupted download')
			}),
		}),
	})
	await nextTurn()
	assert.equal(downloads, 1)
	assert.deepEqual(fixture.messages, [])
	fixture.tick()
	await nextTurn()
	assert.equal(downloads, 2)
	assert.equal(fixture.updates.downloaded, false)
})

test('normal Quit stops the runner and lets the quit installer run without forcing a relaunch', async () => {
	const calls = []
	await finishQuit({
		runner: {
			close: async () => {
				calls.push('stopped')
			},
		},
		updates: {
			install: () => assert.fail('Only Restart requests an explicit relaunch'),
		},
		app: { quit: () => calls.push('quit') },
	})
	assert.deepEqual(calls, ['stopped', 'quit'])
})

test('an installer error still completes the requested quit', async () => {
	const fixture = setup()
	await fixture.updates.check()
	fixture.updater.emit('update-downloaded')
	fixture.updater.quitAndInstall = () =>
		fixture.updater.emit('error', new Error('Installer failed'))
	fixture.updates.install()
	assert.equal(fixture.quits, 1)
})

test('unsigned CI packages never check or install production updates', () => {
	const fixture = setup({ hasUpdateFeed: false })
	assert.equal(fixture.updates, null)
	assert.equal(fixture.checks, 0)
	assert.equal(fixture.installs, 0)
})

test('MSIX installs leave updates to App Installer', () => {
	const fixture = setup({ isMsix: true })
	assert.equal(fixture.updates, null)
	assert.equal(fixture.checks, 0)
	assert.equal(fixture.installs, 0)
})

test('a later failed check preserves a downloaded update and installation is single flight', async () => {
	const fixture = setup()
	await fixture.updates.check()
	fixture.updater.emit('update-downloaded')
	fixture.updater.checkForUpdates = async () => {
		throw new Error('Offline')
	}
	await fixture.updates.check()
	assert.equal(fixture.updates.downloaded, true)
	assert.equal(fixture.updates.install(), true)
	assert.equal(fixture.updates.install(), true)
	assert.equal(fixture.installs, 1)
})
