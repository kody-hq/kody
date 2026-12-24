import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'

test('only the selected socket can acknowledge an authenticated offer for its own account', async () => {
	const stub = env.DESKTOP_ALERTS.getByName(crypto.randomUUID())
	const other = env.DESKTOP_ALERTS.getByName(crypto.randomUUID())
	const alert = { id: 'alert', title: 'Kody', body: 'Private', url: '/account' }
	expect(await stub.offer(alert, false)).toBe('unavailable')
	const device = crypto.randomUUID()
	const headers = { Upgrade: 'websocket', 'X-Alert-Device': device }
	expect((await stub.fetch('https://alerts/socket', { headers })).status).toBe(
		403,
	)
	await stub.register(device, true)
	const connect = async () => {
		const { webSocket } = await stub.fetch('https://alerts/socket', {
			headers,
		})
		if (!webSocket) throw new Error('Missing socket')
		webSocket.accept()
		return webSocket
	}
	const a = await connect()
	const b = await connect()
	a.send('focus')
	const received = new Promise<string>((resolve) =>
		a.addEventListener('message', (event) => resolve(String(event.data)), {
			once: true,
		}),
	)
	const delivery = stub.offer(alert, false)
	const raw = await received
	expect(raw).not.toContain('Private')
	const { id } = JSON.parse(raw) as { id: string }
	expect(await other.claim(id)).toBeNull()
	const claimed = await stub.claim(id)
	expect(claimed).toMatchObject(alert)
	b.send(id + ':' + claimed?.token + ':away')
	a.send(id + ':wrong:away')
	a.send(id + ':' + claimed?.token + ':shown')
	expect(await delivery).toBe('shown')
	expect(await stub.claim(id)).toBeNull()
	const retry = new Promise<string>((resolve) =>
		b.addEventListener('message', (e) => resolve(String(e.data)), {
			once: true,
		}),
	)
	a.addEventListener('message', () => a.close(), { once: true })
	const second = stub.offer(alert, false)
	const next = JSON.parse(await retry) as { id: string }
	const replacement = await stub.claim(next.id)
	b.send(next.id + ':' + replacement?.token + ':shown')
	expect(await second).toBe('shown')
	await stub.register(device, false)
	expect((await stub.fetch('https://alerts/socket', { headers })).status).toBe(
		403,
	)
	b.close()
})
