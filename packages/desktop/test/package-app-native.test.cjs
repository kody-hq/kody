const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const fs = require('node:fs').promises
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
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
	const largeLaunch = { path: '/' + 'x'.repeat(40_000) }
	host.route(weather, largeLaunch)
	host.route(weather, largeLaunch)
	host.route(weather, { path: '/' + 'x'.repeat(70_000) })
	const [command, args] = await launched.promise
	assert.deepEqual(
		[command, args.slice(0, -1)],
		[
			'/usr/bin/open',
			['-g', '-a', '/Applications/Weather.app', '--args', brokerLaunchArgument],
		],
	)
	const connected = await connectNativeHelper({
		userData,
		app: weather,
		launchToken: args.at(-1),
		io,
		handle(method, input) {
			if (method === 'open') routed.resolve(input)
			else if (method === 'stop') setImmediate(() => connected.peer.close())
			else throw new Error('Unexpected request')
		},
	})
	assert.deepEqual(connected.value, weather)
	for (const [index, launch] of [
		{ path: '/forecast?day=1' },
		{ path: '/radar' },
		largeLaunch,
		largeLaunch,
	].entries()) {
		assert.deepEqual(
			await connected.peer.request('launches', index !== 0),
			launch,
		)
		assert.deepEqual(await connected.peer.request('launches'), launch)
	}
	assert.equal(await connected.peer.request('launches', true), null)
	host.route(weather, { path: '/warnings' })
	assert.deepEqual(await routed.promise, { path: '/warnings' })
	const weatherProfile = profilePath(userData, weather)
	const notesProfile = profilePath(userData, notes)
	await fs.mkdir(weatherProfile, { recursive: true })
	await fs.mkdir(notesProfile, { recursive: true })
	await host.stopApp(weather)
	await host.removeProfile(weather)
	await assert.rejects(fs.stat(weatherProfile), { code: 'ENOENT' })
	assert.ok((await fs.stat(notesProfile)).isDirectory())
	assert.deepEqual(failures, ['The package app launch is too large.'])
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
		let openFromHost
		let localStore
		let authClearError
		const quit = Promise.withResolvers()
		app.quit = quit.resolve
		let copiedPreload
		const module = { exports: {} }
		runInNewContext(readFileSync(helper, 'utf8'), {
			module,
			AbortController,
			console: { warn() {} },
			setImmediate,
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
							createPackageAppWindows({ preload, store }) {
								assert.equal(preload, copiedPreload)
								localStore = store
								return {
									menuFor() {},
									publisherMenuFor() {},
									async openNativeApp(record, launch) {
										if (launch.path === '/warm')
											assert.equal(
												record.permissions['https://weather.example']
													.notifications,
												undefined,
											)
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
							async connectNativeHelper({ handle }) {
								openFromHost = handle
								return {
									value: installed,
									peer: {
										onClose() {},
										async request(method, acknowledged) {
											if (method === 'permission') return
											return acknowledged
												? null
												: { path: '/', hidden: true, background: true }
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
						async clearStorageData() {
							if (authClearError) throw authClearError
						},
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
		localStore.setPermission(
			'example',
			'weather',
			'https://weather.example',
			'notifications',
			'granted',
		)
		localStore.setPermission(
			'example',
			'weather',
			'https://weather.example',
			'notifications',
			undefined,
		)
		await openFromHost('open', { path: '/warm' })
		assert.equal(launches.at(-1).path, '/warm')
		authClearError = new Error('Could not clear cookies')
		await assert.rejects(openFromHost('stop'), authClearError)
		await quit.promise
		await assert.rejects(
			openFromHost('open', { path: '/late' }),
			/Invalid package app request/,
		)
	}
})

test('broker startup can retry, slow helpers can connect, and account stop retires cold tokens', async (t) => {
	if (process.platform === 'win32') return t.skip('Requires a Unix socket')
	t.mock.timers.enable({ apis: ['setTimeout'] })
	const userData = await fs.mkdtemp(join(tmpdir(), 'native-app-retry-'))
	t.after(() => fs.rm(userData, { recursive: true, force: true }))
	const app = { owner: 'example', packageName: 'weather' }
	const calls = []
	const tokens = []
	let preparing
	let failStart = true
	const uninstallError = Promise.withResolvers()
	const io = {
		fs: {
			...fs,
			async mkdtemp(path) {
				if (failStart) throw new Error('Broker unavailable')
				return fs.mkdtemp(path)
			},
		},
		async run(...args) {
			calls.push(args)
			if (args[1][3] === '--args' && args[1][4] === brokerLaunchArgument)
				tokens.push(args[1].at(-1))
		},
		delay: async () => {
			throw new Error('No broker retry expected')
		},
	}
	const host = createNativeHost({
		userData,
		io,
		store: { list: () => [app], get: () => app },
		prepare: async () => {
			if (preparing) await preparing.promise
			return '/Applications/Weather.app'
		},
		failed: assert.fail,
		async uninstall() {
			throw new Error('Launcher removal failed')
		},
		uninstallFailed: (record, error) =>
			uninstallError.resolve([record, error.message]),
	})
	await assert.rejects(host.start(), /Broker unavailable/)
	failStart = false
	await host.start()
	t.after(() => host.close())
	async function nextToken() {
		for (let i = 0; i < 100; i++) {
			if (tokens.length) return tokens.shift()
			await delay(5)
		}
		assert.fail('The broker did not launch a helper')
	}
	preparing = Promise.withResolvers()
	host.route(app, { path: '/canceled' })
	await new Promise(setImmediate)
	await host.stopAll()
	preparing.resolve()
	await new Promise(setImmediate)
	assert.equal(calls.length, 0)
	host.route(app, { path: '/disconnected' })
	const first = await nextToken()
	t.mock.timers.tick(20_001)
	const connect = (launchToken) =>
		connectNativeHelper({
			userData,
			app,
			host: '/Applications/Kody.app',
			io,
			launchToken,
			handle() {},
		})
	const connected = await connect(first)
	const closed = Promise.withResolvers()
	connected.peer.onClose(closed.resolve)
	connected.peer.close()
	await closed.promise
	await assert.rejects(connect(first), /No broker retry expected/)
	host.route(app, { path: '/fresh' })
	const second = await nextToken()
	assert.notEqual(second, first)
	const retried = await connect(second)
	assert.deepEqual(await retried.peer.request('launches'), {
		path: '/disconnected',
	})
	assert.deepEqual(await retried.peer.request('launches', true), {
		path: '/fresh',
	})
	const closedAgain = Promise.withResolvers()
	retried.peer.onClose(closedAgain.resolve)
	retried.peer.close()
	await closedAgain.promise
	await assert.rejects(connect(second), /No broker retry expected/)
	host.route(app, { path: '/canceled-token' })
	const canceled = await nextToken()
	t.mock.timers.tick(20_001)
	await host.stopAll()
	await assert.rejects(connect(canceled), /No broker retry expected/)
	host.route(app, { path: '/superseded' })
	const late = await nextToken()
	t.mock.timers.tick(20_001)
	host.route(app, { path: '/latest' })
	assert.equal(await nextToken(), late)
	const latest = await connect(late)
	assert.deepEqual(await latest.peer.request('launches'), { path: '/latest' })
	await latest.peer.request('uninstall')
	assert.deepEqual(await uninstallError.promise, [
		app,
		'Launcher removal failed',
	])
	latest.peer.close()
})
