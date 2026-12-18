const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { setup, types, createActor } = require('xstate')
const { swapAlreadyTried } = require('./architecture.cjs')

const updateReadinessState = setup({
	schemas: {
		events: {
			DOWNLOAD: /** @type {import('xstate').TypeSchema<{}>} */ (types()),
			INSTALL: /** @type {import('xstate').TypeSchema<{}>} */ (types()),
		},
	},
}).createMachine({
	id: 'desktop.update_readiness',
	description:
		'Downloaded readiness survives failed checks; a new download resets installation readiness until the app quits.',
	initial: 'waiting',
	states: {
		waiting: { on: { DOWNLOAD: { target: 'downloaded' } } },
		downloaded: { on: { DOWNLOAD: {}, INSTALL: { target: 'installing' } } },
		installing: { on: { DOWNLOAD: { target: 'downloaded' } } },
	},
})

const updateCheckState = setup({
	schemas: {
		context:
			/** @type {import('xstate').TypeSchema<{ promise: Promise<void> | null, manual: boolean }>} */ (
				types()
			),
		events: {
			CHECK:
				/** @type {import('xstate').TypeSchema<{promise: Promise<void>}>} */ (
					types()
				),
			REQUEST_FEEDBACK: /** @type {import('xstate').TypeSchema<{}>} */ (
				types()
			),
			SETTLED: /** @type {import('xstate').TypeSchema<{}>} */ (types()),
		},
	},
}).createMachine({
	id: 'desktop.update_check',
	description:
		'One update check owns its promise through download and manual feedback, independently of downloaded readiness.',
	initial: 'idle',
	context: { promise: null, manual: false },
	states: {
		idle: {
			on: {
				CHECK: {
					target: 'checking',
					context: ({ event }) => ({ promise: event.promise }),
				},
			},
		},
		checking: {
			on: {
				REQUEST_FEEDBACK: { context: () => ({ manual: true }) },
				SETTLED: {
					target: 'idle',
					context: () => ({ promise: null, manual: false }),
				},
			},
		},
	},
})

// electron-builder marks .deb installs with resources/package-type. Those
// update by downloading the new .deb; electron-updater updates AppImages.
function isDebInstall(resourcesPath = process.resourcesPath) {
	try {
		return (
			readFileSync(join(resourcesPath, 'package-type'), 'utf8').trim() === 'deb'
		)
	} catch {
		return false
	}
}

// Updates stay in the main process. Quitting is owned by main.cjs so the
// execution runner always finishes shutting down before replacing the app.
function startUpdates({
	app,
	updater,
	dialog,
	changed,
	hasUpdateFeed = !!process.resourcesPath &&
		existsSync(join(process.resourcesPath, 'app-update.yml')),
	setIntervalFn = setInterval,
	// MSIX installs update through App Installer; electron-updater cannot
	// replace a package install.
	isMsix = process.windowsStore === true,
	isDeb = isDebInstall(),
	// { mismatch, record } from architecture.cjs when this build runs
	// translated on an arm64 host.
	architecture = null,
	architectureChanged = () => {},
	// Electron's own autoUpdater. On macOS electron-updater reports a download
	// before Squirrel.Mac has staged it; only this one's update-downloaded
	// means a quit will install the bundle.
	nativeUpdater = null,
}) {
	if (!app.isPackaged || !hasUpdateFeed || isMsix || isDeb) return null
	const readiness = createActor(updateReadinessState).start()
	const checking = createActor(updateCheckState).start()
	updater.autoDownload = true
	updater.autoInstallOnAppQuit = true
	updater.allowPrerelease = false
	updater.allowDowngrade = false
	const swap = startArchitectureSwap({ app, updater, architecture })
	let architectureStatus = swap
		? 'switching'
		: architecture?.mismatch
			? 'failed'
			: null
	function swapFailed(error) {
		if (architectureStatus !== 'switching') return
		console.warn(
			`Kody could not switch to the ${architecture.mismatch.native} build: ${error?.message ?? error}`,
		)
		architecture.record.write({ version: app.getVersion(), state: 'failed' })
		swap.restore()
		architectureStatus = 'failed'
		architectureChanged()
	}
	updater.on('error', (error) => {
		if (architectureStatus === 'switching') swapFailed(error)
		else console.warn('Kody update failed, it will retry.')
	})
	// Installing happens on quit once Squirrel.Mac staged the bundle; a
	// relaunch that is still translated at this version after that means
	// macOS did not take the other architecture. A quit before staging leaves
	// no record, so the next launch tries again.
	if (swap)
		nativeUpdater?.on('update-downloaded', () => {
			if (architectureStatus !== 'switching') return
			// A later check can fail while the native bundle is already
			// staged. Keep the channel and let the next launch judge the swap.
			architectureStatus = 'staged'
			architecture.record.write({
				version: app.getVersion(),
				state: 'installing',
			})
		})
	updater.on('update-downloaded', () => {
		readiness.send({ type: 'DOWNLOAD' })
		changed()
	})
	async function check(manual = false) {
		const snapshot = checking.getSnapshot()
		if (snapshot.value === 'checking') {
			if (manual) checking.send({ type: 'REQUEST_FEEDBACK' })
			return snapshot.context.promise
		}
		const promise = Promise.resolve().then(async () => {
			try {
				const result = await updater.checkForUpdates()
				await result?.downloadPromise
				if (
					checking.getSnapshot().context.manual &&
					result &&
					!result.isUpdateAvailable
				)
					await dialog.showMessageBox({
						message: 'Kody is up to date.',
						buttons: ['OK'],
					})
			} catch {
				if (checking.getSnapshot().context.manual)
					await dialog.showMessageBox({
						message: 'Could not check for updates. Try again later.',
						buttons: ['OK'],
					})
			} finally {
				checking.send({ type: 'SETTLED' })
			}
		})
		checking.send({ type: 'CHECK', promise })
		if (manual) checking.send({ type: 'REQUEST_FEEDBACK' })
		return promise
	}
	void check()
	const timer = setIntervalFn(() => void check(), 5 * 60 * 1000)
	timer.unref()
	return {
		check: () => check(true),
		get architecture() {
			return architectureStatus === 'staged' ? 'switching' : architectureStatus
		},
		get downloaded() {
			return readiness.getSnapshot().value !== 'waiting'
		},
		stop: () => clearInterval(timer),
		install: () => {
			if (readiness.getSnapshot().value === 'waiting') return false
			if (readiness.getSnapshot().value === 'installing') return true
			readiness.send({ type: 'INSTALL' })
			// Some installers report failure through an event instead of throwing.
			// Finish the requested quit even when installation cannot start.
			updater.once('error', () => app.quit())
			updater.quitAndInstall(false, true)
			return true
		},
	}
}
// Points electron-updater at the native architecture's channel. Setting a
// channel turns downgrades on, so they are turned back off, and the running
// version is ranked just below its own release so the same version (or any
// newer one) of the native build installs, never an older one.
function startArchitectureSwap({ app, updater, architecture }) {
	const mismatch = architecture?.mismatch
	if (!mismatch?.selfUpdate) return null
	const version = app.getVersion()
	if (swapAlreadyTried(architecture.record.read(), version)) {
		architecture.record.write({ version, state: 'failed' })
		return null
	}
	const ownVersion = updater.currentVersion
	updater.channel = `latest-${mismatch.native}`
	updater.allowDowngrade = false
	// electron-updater compares with its own semver copy, so build the
	// lowered version from the class it already uses.
	updater.currentVersion = new ownVersion.constructor(
		`${version}-${mismatch.arch}`,
	)
	return {
		restore() {
			updater.channel = `latest-${mismatch.arch}`
			updater.allowDowngrade = false
			updater.currentVersion = ownVersion
		},
	}
}
async function finishQuit({ runner, updates, app, restart = false }) {
	await runner.close()
	if (!restart || !updates?.install()) app.quit()
}
module.exports = {
	isDebInstall,
	startUpdates,
	startArchitectureSwap,
	finishQuit,
	updateReadinessState,
	updateCheckState,
}
