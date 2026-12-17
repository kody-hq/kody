const { execFile } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs').promises
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { promisify } = require('node:util')
const { packageAppKey } = require('./package-app-links.cjs')
const {
	connectPackageAppBroker,
	maxMessage,
	startPackageAppBroker,
} = require('./package-app-ipc.cjs')

const run = promisify(execFile)
const hostArgument = '--package-app-host'
const brokerLaunchArgument = '--package-app-broker-launch'
const keyFor = (record) => packageAppKey(record.owner, record.packageName)
const profilePath = (userData, record) =>
	join(userData, 'package-app-profiles', record.owner, record.packageName)

function createNativeHost({
	userData,
	store,
	prepare,
	grant,
	rename,
	uninstall,
	loginChanged,
	failed,
	uninstallFailed = (_app, error) => failed(error),
	io = { fs, run },
}) {
	const peers = new Map()
	const pending = new Map()
	let broker
	let closing = false
	let stoppingAll

	function start() {
		return (broker ??= startPackageAppBroker({
			userData,
			fs: io.fs,
			accept(identity, peer, launchToken) {
				const app = store.list().find((record) => keyFor(record) === identity)
				if (
					!app ||
					closing ||
					stoppingAll ||
					peers.has(identity) ||
					(launchToken !== undefined &&
						(!launchToken || pending.get(identity)?.token !== launchToken))
				)
					throw new Error('This package app cannot connect.')
				const connection = { peer, stopped: false }
				peers.set(identity, connection)
				connection.closed = new Promise((resolve) =>
					peer.onClose(() => {
						connection.disconnected = true
						if (peers.get(identity) === connection) {
							peers.delete(identity)
							const queued = pending.get(identity)
							if (queued && !queued.retried && !closing && !stoppingAll) {
								const retry = {
									launches: queued.launches,
									token: randomUUID(),
									retried: true,
								}
								pending.set(identity, retry)
								launchHelper(app, identity, retry)
							} else {
								pending.delete(identity)
							}
						}
						resolve()
					}),
				)
				peer.handle(async (method, input) => {
					const current = store.get(app.owner, app.packageName)
					if (!current || connection.stopped)
						throw new Error('This package app is not running.')
					switch (method) {
						case 'launches': {
							const queued = pending.get(identity)
							if (!queued) return null
							if (input === true && connection.batch === queued)
								queued.launches.shift()
							if (!queued.launches.length) {
								pending.delete(identity)
								return null
							}
							connection.batch = queued
							return queued.launches[0]
						}
						case 'grant':
							return grant(
								input,
								() => !connection.stopped && !connection.disconnected,
							)
						case 'rename':
							return rename(current, input)
						case 'uninstall':
							void uninstall(current).catch((error) =>
								uninstallFailed(current, error),
							)
							return
						case 'bounds':
							store.setBounds(app.owner, app.packageName, input)
							return
						case 'permission':
							store.setPermission(
								app.owner,
								app.packageName,
								input.origin,
								input.kind,
								input.state,
							)
							return
						case 'settings':
							return store.put({
								...current,
								...(Object.hasOwn(input, 'menuBar')
									? { menuBar: input.menuBar }
									: {}),
								...(Object.hasOwn(input, 'startAtLogin')
									? { startAtLogin: input.startAtLogin }
									: {}),
							})
						case 'login':
							loginChanged()
							return
						default:
							throw new Error('Unknown package app request.')
					}
				})
				return store.get(app.owner, app.packageName)
			},
		}).catch((error) => {
			broker = undefined
			throw error
		}))
	}

	function route(app, launch) {
		if (closing || stoppingAll) return
		if (Buffer.byteLength(JSON.stringify(launch)) > maxMessage - 1024) {
			failed(new Error('The package app launch is too large.'))
			return
		}
		const key = keyFor(app)
		const waiting = pending.get(key)
		if (waiting && (!waiting.retryable || peers.has(key))) {
			waiting.launches.push(launch)
			return
		}
		const live = peers.get(key)
		if (live && !live.stopped) {
			void live.peer.request('open', launch).catch(failed)
			return
		}
		if (live?.stopped) return
		const queued = { launches: [launch], token: waiting?.token ?? randomUUID() }
		pending.set(key, queued)
		launchHelper(app, key, queued)
	}

	function launchHelper(app, key, queued) {
		void (async () => {
			await start()
			const path = await prepare(app)
			if (pending.get(key) !== queued || closing || peers.has(key)) return
			const timer = setTimeout(() => {
				if (pending.get(key) === queued && !peers.has(key))
					queued.retryable = true
			}, 20_000)
			timer.unref()
			await io.run('/usr/bin/open', [
				'-g',
				'-a',
				path,
				'--args',
				brokerLaunchArgument,
				queued.token,
			])
		})().catch((error) => {
			if (pending.get(key) === queued) pending.delete(key)
			failed(error)
		})
	}

	function stop(connection) {
		return (connection.stopping ??= (async () => {
			connection.stopped = true
			await connection.peer.request('stop').catch((error) => {
				if (!connection.disconnected) throw error
			})
			await Promise.race([
				connection.closed,
				delay(3_000, null, { ref: false }).then(() => {
					throw new Error('The package app did not quit.')
				}),
			])
		})().catch((error) => {
			connection.stopped = false
			connection.stopping = undefined
			throw error
		}))
	}

	return {
		start,
		route,
		stopApp(app) {
			const key = keyFor(app)
			pending.delete(key)
			const connection = peers.get(key)
			return connection && stop(connection)
		},
		removeProfile: (app) =>
			io.fs.rm(profilePath(userData, app), { recursive: true, force: true }),
		stopAll() {
			pending.clear()
			return (stoppingAll ??= Promise.allSettled([...peers.values()].map(stop))
				.then((results) => {
					const failure = results.find((result) => result.status === 'rejected')
					if (failure) throw failure.reason
				})
				.finally(() => {
					stoppingAll = undefined
				}))
		},
		async close() {
			closing = true
			pending.clear()
			try {
				await this.stopAll()
			} finally {
				if (broker) await (await broker)()
			}
		},
	}
}

async function connectNativeHelper({
	userData,
	app,
	host,
	handle,
	launchToken,
	io = { fs, run, delay },
}) {
	const connect = () =>
		connectPackageAppBroker({
			userData,
			fs: io.fs,
			identity: keyFor(app),
			handle,
			launchToken,
		})
	try {
		return await connect()
	} catch {
		await io.run('/usr/bin/open', ['-g', '-a', host, '--args', hostArgument])
		for (let retry = 0; retry < 50; retry++) {
			await io.delay(200)
			try {
				return await connect()
			} catch {
				continue
			}
		}
		throw new Error('Kody could not connect to this package app.')
	}
}

module.exports = {
	brokerLaunchArgument,
	connectNativeHelper,
	createNativeHost,
	hostArgument,
	profilePath,
}
