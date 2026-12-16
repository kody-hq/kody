const assert = require('node:assert/strict')
const fs = require('node:fs').promises
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const {
	connectNativeHelper,
	createNativeHost,
	profilePath,
} = require('../package-app-native.cjs')

test('cold links are queued for their app, warm links use its peer, and uninstall removes only its profile', async (t) => {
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
		['-g', '-a', '/Applications/Weather.app'],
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
