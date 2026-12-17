const { randomBytes, randomUUID, timingSafeEqual } = require('node:crypto')
const { createConnection, createServer } = require('node:net')
const { tmpdir } = require('node:os')
const { isAbsolute, join } = require('node:path')

const maxMessage = 64 * 1024
const requestTimeout = 20_000

function channel(socket) {
	let buffer = Buffer.alloc(0)
	const pending = new Map()
	let active = 0
	let nextId = 0
	let handler
	const send = (message) => {
		const frame = Buffer.from(JSON.stringify(message) + '\n')
		if (frame.length > maxMessage || socket.destroyed) return false
		socket.write(frame)
		return true
	}
	socket.on('data', (chunk) => {
		buffer = Buffer.concat([buffer, chunk])
		while (buffer.length) {
			const newline = buffer.indexOf(10)
			if ((newline < 0 ? buffer.length : newline + 1) > maxMessage)
				return socket.destroy()
			if (newline < 0) return
			let message
			try {
				message = JSON.parse(buffer.subarray(0, newline).toString('utf8'))
			} catch {
				return socket.destroy()
			}
			buffer = buffer.subarray(newline + 1)
			if (!message || !Number.isSafeInteger(message.id) || message.id < 1)
				return socket.destroy()
			if (typeof message.method === 'string') {
				if (!handler || active >= 32) return socket.destroy()
				const respond = handler
				active++
				void Promise.resolve()
					.then(() => respond(message.method, message.input))
					.then(
						(value) => {
							if (!send({ id: message.id, value })) socket.destroy()
						},
						() => send({ id: message.id, failed: true }),
					)
					.finally(() => {
						active--
					})
			} else {
				pending.get(message.id)?.(message)
			}
		}
	})
	socket.on('error', () => socket.destroy())
	socket.once('close', () => {
		for (const settle of pending.values()) settle({ failed: true })
	})
	return {
		handle: (fn) => {
			handler = fn
		},
		request(method, input) {
			return new Promise((resolve, reject) => {
				if (pending.size >= 32)
					return reject(new Error('Too many package app requests.'))
				const id = ++nextId
				const finish = ({ value, failed }) => {
					pending.delete(id)
					clearTimeout(timer)
					if (failed) reject(new Error('The package app request failed.'))
					else resolve(value)
				}
				const timer = setTimeout(() => finish({ failed: true }), requestTimeout)
				pending.set(id, finish)
				if (!send({ id, method, input })) finish({ failed: true })
			})
		},
		close: () => socket.destroy(),
		onClose: (fn) => socket.once('close', fn),
	}
}

function rendezvous(userData) {
	return join(userData, 'package-app-broker.json')
}

async function startPackageAppBroker({ userData, fs, accept }) {
	const directory = await fs.mkdtemp(join(tmpdir(), 'kody-apps-'))
	const address = join(directory, 'ipc')
	const key = randomBytes(32).toString('hex')
	const peers = new Set()
	const server = createServer((socket) => {
		const peer = channel(socket)
		peers.add(peer)
		const deadline = setTimeout(() => peer.close(), 5_000)
		peer.onClose(() => {
			clearTimeout(deadline)
			peers.delete(peer)
		})
		peer.handle((method, input) => {
			if (
				method !== 'connect' ||
				typeof input?.key !== 'string' ||
				!/^[a-f0-9]{64}$/.test(input.key) ||
				!timingSafeEqual(Buffer.from(input.key), Buffer.from(key))
			) {
				peer.close()
				return
			}
			clearTimeout(deadline)
			peer.handle(() => {
				throw new Error('Package app is connecting.')
			})
			return accept(input.identity, peer, input.launchToken)
		})
	})
	const discovery = rendezvous(userData)
	const temporary = discovery + '.' + randomUUID() + '.tmp'
	try {
		await fs.chmod(directory, 0o700)
		await new Promise((resolve, reject) => {
			server.once('error', reject)
			server.listen(address, resolve)
		})
		await fs.mkdir(userData, { recursive: true })
		await fs.writeFile(temporary, JSON.stringify({ address, key }), {
			mode: 0o600,
			flag: 'wx',
		})
		await fs.rename(temporary, discovery)
	} catch (error) {
		server.close()
		await fs.rm(temporary, { force: true })
		await fs.rm(directory, { recursive: true, force: true })
		throw error
	}
	let closing
	return () =>
		(closing ??= (async () => {
			for (const peer of peers) peer.close()
			await new Promise((resolve) => server.close(resolve))
			await fs.rm(discovery, { force: true })
			await fs.rm(directory, { recursive: true, force: true })
		})())
}

async function connectPackageAppBroker({
	userData,
	fs,
	identity,
	handle,
	launchToken,
}) {
	const discovery = rendezvous(userData)
	const info = await fs.lstat(discovery)
	if (!info.isFile() || (info.mode & 0o077) !== 0)
		throw new Error('The package app broker is not private.')
	const data = JSON.parse(await fs.readFile(discovery, 'utf8'))
	if (
		typeof data?.address !== 'string' ||
		!isAbsolute(data.address) ||
		typeof data?.key !== 'string' ||
		!/^[a-f0-9]{64}$/.test(data.key)
	)
		throw new Error('Invalid package app broker.')
	const peer = channel(createConnection(data.address))
	peer.handle(handle)
	try {
		const value = await peer.request('connect', {
			key: data.key,
			identity,
			launchToken,
		})
		return { peer, value }
	} catch (error) {
		peer.close()
		throw error
	}
}

module.exports = { connectPackageAppBroker, maxMessage, startPackageAppBroker }
