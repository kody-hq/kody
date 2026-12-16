const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const {
	connectPackageAppBroker,
	startPackageAppBroker,
} = require('../package-app-ipc.cjs')

test('the private broker routes requests to the connected package process', async (t) => {
	if (process.platform === 'win32') return t.skip('Requires a Unix socket')
	const userData = await fs.mkdtemp(join(tmpdir(), 'kody-ipc-test-'))
	t.after(() => fs.rm(userData, { recursive: true, force: true }))
	const peers = new Map()
	const stop = await startPackageAppBroker({
		userData,
		fs,
		accept(identity, peer) {
			if (!['example/weather', 'example/notes'].includes(identity)) {
				peer.close()
				return
			}
			peers.set(identity, peer)
			peer.handle((method) => {
				if (method === 'identify') return identity
				throw new Error('Not allowed.')
			})
			return 'ready'
		},
	})
	t.after(stop)
	const opened = []
	for (const pkg of ['weather', 'notes']) {
		const identity = `example/${pkg}`
		const { value, peer } = await connectPackageAppBroker({
			userData,
			fs,
			identity,
			handle(method, input) {
				if (method !== 'open') throw new Error('Not allowed.')
				opened.push({ pkg, path: input })
			},
		})
		assert.equal(value, 'ready')
		assert.equal(await peer.request('identify'), identity)
	}
	await peers.get('example/notes').request('open', '/entries/3')
	assert.deepEqual(opened, [{ pkg: 'notes', path: '/entries/3' }])
	await assert.rejects(
		connectPackageAppBroker({
			userData,
			fs,
			identity: 'example/unknown',
			handle() {},
		}),
		/failed/,
	)
	await stop()
	await assert.rejects(fs.stat(join(userData, 'package-app-broker.json')), {
		code: 'ENOENT',
	})
})

test('a helper refuses to use broker credentials readable by another user', async (t) => {
	const userData = await fs.mkdtemp(join(tmpdir(), 'kody-ipc-test-'))
	t.after(() => fs.rm(userData, { recursive: true, force: true }))
	const discovery = join(userData, 'package-app-broker.json')
	await fs.writeFile(discovery, '{}')
	await fs.chmod(discovery, 0o644)
	await assert.rejects(
		connectPackageAppBroker({
			userData,
			fs,
			identity: 'example/notes',
			handle() {},
		}),
		/not private/,
	)
})
