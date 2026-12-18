const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { test } = require('node:test')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { AppUpdater } = require('electron-updater/out/AppUpdater')
const {
	architectureMismatch,
	createSwapRecord,
	nativeDownloadUrl,
} = require('../architecture.cjs')
const { startUpdates, startArchitectureSwap } = require('../updates.cjs')

const translatedMac = architectureMismatch({
	platform: 'darwin',
	arch: 'x64',
	translated: true,
	machine: 'x86_64',
})

test('mismatch comes from platform facts, and only macOS swaps itself', () => {
	assert.deepEqual(translatedMac, {
		arch: 'x64',
		native: 'arm64',
		platform: 'darwin',
		selfUpdate: true,
	})
	assert.equal(
		architectureMismatch({
			platform: 'darwin',
			arch: 'x64',
			machine: 'x86_64',
		}),
		null,
	)
	assert.equal(
		architectureMismatch({
			platform: 'darwin',
			arch: 'arm64',
			translated: false,
			machine: 'arm64',
		}),
		null,
	)
	assert.equal(
		architectureMismatch({ platform: 'win32', arch: 'x64', translated: true })
			.selfUpdate,
		false,
	)
	assert.equal(
		architectureMismatch({ platform: 'linux', arch: 'x64', machine: 'aarch64' })
			.selfUpdate,
		false,
	)
	assert.equal(
		architectureMismatch({ platform: 'linux', arch: 'x64', machine: 'x86_64' }),
		null,
	)
	assert.equal(
		nativeDownloadUrl('https://kody.codes', translatedMac),
		'https://kody.codes/download?platform=mac&arch=arm64',
	)
})

function realUpdater(version) {
	return new AppUpdater(null, {
		version,
		name: 'Kody',
		isPackaged: true,
		appUpdateConfigPath: '/missing/app-update.yml',
		userDataPath: tmpdir(),
		baseCachePath: tmpdir(),
		whenReady: () => Promise.resolve(),
		onQuit() {},
		quit() {},
		relaunch() {},
	})
}

function memoryRecord(initial = null) {
	let saved = initial
	return {
		read: () => saved,
		write: (record) => {
			saved = record
		},
		get saved() {
			return saved
		},
	}
}

test('the channel switch keeps downgrades off and installs the same or a newer native build only', async () => {
	const updater = realUpdater('0.1.204')
	updater.allowDowngrade = false
	const swap = startArchitectureSwap({
		app: { getVersion: () => '0.1.204' },
		updater,
		architecture: { mismatch: translatedMac, record: memoryRecord() },
	})
	assert.equal(updater.channel, 'latest-arm64')
	assert.equal(updater.allowDowngrade, false)
	assert.equal(await updater.isUpdateAvailable({ version: '0.1.204' }), true)
	assert.equal(await updater.isUpdateAvailable({ version: '0.1.205' }), true)
	assert.equal(await updater.isUpdateAvailable({ version: '0.1.203' }), false)
	assert.equal(await updater.isUpdateAvailable({ version: '0.0.1' }), false)
	swap.restore()
	assert.equal(updater.channel, 'latest-x64')
	assert.equal(updater.allowDowngrade, false)
	assert.equal(await updater.isUpdateAvailable({ version: '0.1.204' }), false)
	assert.equal(await updater.isUpdateAvailable({ version: '0.1.203' }), false)
})

function start({ version = '0.1.204', record = memoryRecord() } = {}) {
	const updater = new EventEmitter()
	let channel = null
	Object.defineProperty(updater, 'channel', {
		get: () => channel,
		// Mirrors electron-updater: assigning a channel enables downgrades.
		set: (value) => {
			channel = value
			updater.allowDowngrade = true
		},
	})
	updater.currentVersion = realUpdater(version).currentVersion
	updater.checkForUpdates = () =>
		Promise.resolve({ isUpdateAvailable: false, updateInfo: { version } })
	updater.quitAndInstall = () => {}
	const nativeUpdater = new EventEmitter()
	let changes = 0
	const updates = startUpdates({
		app: { isPackaged: true, getVersion: () => version, quit() {} },
		updater,
		hasUpdateFeed: true,
		isMsix: false,
		isDeb: false,
		dialog: { showMessageBox: async () => {} },
		changed: () => {},
		setIntervalFn: () => ({ unref() {} }),
		architecture: { mismatch: translatedMac, record },
		architectureChanged: () => {
			changes++
		},
		nativeUpdater,
	})
	return {
		updates,
		updater,
		nativeUpdater,
		record,
		get changes() {
			return changes
		},
	}
}

test('a translated Mac switches to the native channel and downloads it as a normal update', () => {
	const launch = start()
	assert.equal(launch.updater.channel, 'latest-arm64')
	assert.equal(launch.updater.allowDowngrade, false)
	assert.equal(launch.updater.autoDownload, true)
	assert.equal(launch.updates.architecture, 'switching')
	launch.updater.emit('update-downloaded')
	assert.equal(launch.updates.downloaded, true)
	// electron-updater reports the download before Squirrel.Mac staged it.
	assert.equal(launch.record.saved, null)
	launch.nativeUpdater.emit('update-downloaded')
	assert.deepEqual(launch.record.saved, {
		version: '0.1.204',
		state: 'installing',
	})
})

test('a later check error preserves a native bundle already staged for restart', () => {
	const launch = start()
	launch.updater.emit('update-downloaded')
	launch.nativeUpdater.emit('update-downloaded')
	const warn = console.warn
	try {
		console.warn = () => {}
		launch.updater.emit('error', new Error('Update feed offline'))
	} finally {
		console.warn = warn
	}
	assert.equal(launch.changes, 0)
	assert.equal(launch.updates.architecture, 'switching')
	assert.equal(launch.updates.downloaded, true)
	assert.equal(launch.updater.channel, 'latest-arm64')
	assert.deepEqual(launch.record.saved, {
		version: '0.1.204',
		state: 'installing',
	})
})

test('a quit before macOS staged the native bundle retries the swap on the next launch', () => {
	const first = start()
	first.updater.emit('update-downloaded')
	assert.equal(first.record.saved, null)
	const relaunch = start({ record: first.record })
	assert.equal(relaunch.updates.architecture, 'switching')
	assert.equal(relaunch.updater.channel, 'latest-arm64')
})

test('a failed swap shows the banner once and never retries at the same version', () => {
	const warn = console.warn
	console.warn = () => {}
	try {
		const first = start()
		first.updater.emit('error', new Error('Cannot find latest-arm64-mac.yml'))
		assert.equal(first.updates.architecture, 'failed')
		assert.equal(first.changes, 1)
		assert.equal(first.updater.channel, 'latest-x64')
		assert.equal(first.updater.allowDowngrade, false)
		first.updater.emit('error', new Error('Offline'))
		assert.equal(first.changes, 1)

		const again = start({ record: first.record })
		assert.equal(again.updates.architecture, 'failed')
		assert.equal(again.updater.channel, null)
	} finally {
		console.warn = warn
	}
})

test('a relaunch that is still translated after installing counts as a refused swap', () => {
	const record = memoryRecord({ version: '0.1.204', state: 'installing' })
	const relaunch = start({ record })
	assert.equal(relaunch.updates.architecture, 'failed')
	assert.equal(relaunch.updater.channel, null)
	assert.deepEqual(record.saved, { version: '0.1.204', state: 'failed' })
	const nextRelease = start({ version: '0.1.205', record })
	assert.equal(nextRelease.updates.architecture, 'switching')
})

test('the swap record survives restarts and ignores unreadable files', () => {
	const directory = mkdtempSync(join(tmpdir(), 'kody-swap-'))
	try {
		const record = createSwapRecord(join(directory, 'nested', 'swap.json'))
		assert.equal(record.read(), null)
		record.write({ version: '0.1.204', state: 'failed' })
		assert.deepEqual(
			createSwapRecord(join(directory, 'nested', 'swap.json')).read(),
			{ version: '0.1.204', state: 'failed' },
		)
		record.clear()
		assert.equal(record.read(), null)
		record.clear()
		writeFileSync(join(directory, 'file'), '')
		const blocked = createSwapRecord(join(directory, 'file', 'swap.json'))
		blocked.write({ version: '0.1.204', state: 'failed' })
		assert.equal(blocked.read(), null)
	} finally {
		rmSync(directory, { recursive: true, force: true })
	}
})
