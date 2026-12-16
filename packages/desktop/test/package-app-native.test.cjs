const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const fs = require('node:fs').promises
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { test } = require('node:test')
const { runInNewContext } = require('node:vm')
const {
	brokerLaunchArgument,
	connectNativeHelper,
	createNativeHost,
	profilePath,
} = require('../package-app-native.cjs')

test('cold links are queued for their app, warm links use its peer, and uninstall removes only its profile', async (t) => {
	if (process.platform === 'win32') return t.skip('Requires a Unix socket')
	const userData = await fs.mkdtemp(join(tmpdir(), 'native-app-routing-'))
	t.after(() => fs.rm(userData, { recursive: true, force: true }))
	const weather = { owner: 'example', packageName: 'weather' }
	const notes = { owner: 'example', packageName: 'notes' }
	const launched = Promise.withResolvers()
	const routed = Promise.withResolvers()
	const failures = []
	const io = { fs, run: async (...args) => launched.resolve(args) }
	const host = createNativeHost({
		userData,
		io,
		store: {
			list: () => [weather, notes],
			get: (_, name) => (name === 'weather' ? weather : notes),
		},
		prepare: async () => '/Applications/Weather.app',
		failed: (error) => failures.push(error.message),
	})
	await host.start()
	t.after(() => host.close())
	host.route(weather, { path: '/forecast?day=1' })
	host.route(weather, { path: '/radar' })
	assert.deepEqual(await launched.promise, [
		'/usr/bin/open',
		['-g', '-a', '/Applications/Weather.app', '--args', brokerLaunchArgument],
	])
	const connected = await connectNativeHelper({
		userData,
		app: weather,
		io,
		handle(method, input) {
			if (method === 'open') routed.resolve(input)
			else if (method === 'stop') setImmediate(() => connected.peer.close())
			else throw new Error('Unexpected request')
		},
	})
	assert.deepEqual(connected.value, weather)
	assert.deepEqual(await connected.peer.request('launches'), [
		{ path: '/forecast?day=1' },
		{ path: '/radar' },
	])
	host.route(weather, { path: '/warnings' })
	assert.deepEqual(await routed.promise, {
		app: weather,
		launch: { path: '/warnings' },
	})
	const weatherProfile = profilePath(userData, weather)
	const notesProfile = profilePath(userData, notes)
	await fs.mkdir(weatherProfile, { recursive: true })
	await fs.mkdir(notesProfile, { recursive: true })
	await host.stopApp(weather)
	await host.removeProfile(weather)
	await assert.rejects(fs.stat(weatherProfile), { code: 'ENOENT' })
	assert.ok((await fs.stat(notesProfile)).isDirectory())
	assert.deepEqual(failures, [])
})

test('direct launch and startup activation focus a window even with a queued tray restore', async () => {
	const installed = {
		owner: 'example',
		packageName: 'weather',
		name: 'Weather',
	}
	const link = 'kody://app/example/weather'
	const helper = require.resolve('../package-app-helper.cjs')
	const load = createRequire(helper)
	for (const [direct, activate, visible] of [
		[true, false, true],
		[false, true, true],
		[false, false, false],
	]) {
		const app = Object.assign(new EventEmitter(), {
			getPath: () => '/profile',
			setPath() {},
			setName() {},
			requestSingleInstanceLock: () => true,
			async whenReady() {},
		})
		const launches = []
		let copiedPreload
		const module = { exports: {} }
		runInNewContext(readFileSync(helper, 'utf8'), {
			module,
			__dirname: dirname(helper),
			process: { argv: direct ? [] : [brokerLaunchArgument] },
			require(id) {
				switch (id) {
					case './package-app-mac.cjs':
						return {
							async preflightMacHelper() {
								if (activate) app.emit('activate')
								return { mode: 'package-app', marker: {} }
							},
						}
					case './package-apps.cjs':
						return {
							PackageAppStore: class {
								get() {
									return installed
								}
							},
							packageAppStorePath: () => '/profile/package-apps.json',
						}
					case './package-app-windows.cjs':
						return {
							createPackageAppWindows({ preload }) {
								assert.equal(preload, copiedPreload)
								return {
									menuFor() {},
									publisherMenuFor() {},
									async openNativeApp(_, launch) {
										launches.push(launch)
									},
								}
							},
						}
					case './package-app-session.cjs':
						return { async signInPackageApp() {} }
					case './package-app-native.cjs':
						return {
							brokerLaunchArgument,
							profilePath,
							async connectNativeHelper() {
								return {
									value: installed,
									peer: {
										onClose() {},
										async request() {
											return [{ path: '/', hidden: true, background: true }]
										},
									},
								}
							},
						}
					default:
						return load(id)
				}
			},
		})
		await module.exports.startPackageAppHelper({
			electron: {
				app,
				BrowserWindow: { getFocusedWindow: () => null },
				Menu: { buildFromTemplate: () => [], setApplicationMenu() {} },
				ipcMain: { on() {}, handle() {} },
				session: {
					fromPartition: () => ({
						async clearStorageData() {},
						setPermissionRequestHandler() {},
						setPermissionCheckHandler() {},
					}),
				},
			},
			fs: {
				readFileSync: () => JSON.stringify({ link }),
				mkdirSync() {},
				promises: {
					async copyFile(from, to) {
						assert.equal(from, join(dirname(helper), 'package-app-preload.cjs'))
						assert.equal(
							to,
							join(
								profilePath('/profile', installed),
								'package-app-preload.cjs',
							),
						)
						copiedPreload = to
					},
				},
			},
		})
		assert.equal(
			launches.some((launch) => !launch.hidden),
			visible,
		)
	}
})
