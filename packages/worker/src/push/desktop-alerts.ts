import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { DurableObject } from 'cloudflare:workers'

type Alert = { id: string; title: string; body: string; url: string }
type Receipt = 'shown' | 'away' | 'unavailable'

/** One rendezvous per person. No messages or session credentials at rest.
 * Offers carry a random ID and an idle-delivery flag. The claim endpoint
 * authenticates the same account before returning the alert and receipt token.
 */
export class DesktopAlerts extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env)
		ctx.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair('ping', 'pong'),
		)
	}

	private readonly pending = new Map<
		string,
		{
			socket: WebSocket
			alert: Alert
			token: string
			expires: number
			finish: (result: Receipt) => void
		}
	>()

	// Only opaque hashes of explicitly enabled installations are retained.
	async register(device: string, enabled: boolean) {
		const hash = await sha256Hex(device)
		const devices = this.ctx.storage.kv.get<Array<string>>('devices') ?? []
		const next = devices.filter((key) => key !== hash)
		if (enabled) next.push(hash)
		if (next.length > 32) throw new Error('Too many Macs enabled.')
		this.ctx.storage.kv.put('devices', next)
		if (!enabled)
			for (const socket of this.ctx.getWebSockets(hash)) {
				this.webSocketClose(socket)
				socket.close(1000, 'Disabled')
			}
	}

	override async fetch(request: Request) {
		if (request.headers.get('Upgrade') !== 'websocket')
			return new Response(null, { status: 400 })
		if (new URL(request.url).pathname === '/inbox') {
			if (this.ctx.getWebSockets('inbox').length >= 16)
				return new Response(null, { status: 429 })
			const pair = new WebSocketPair()
			this.ctx.acceptWebSocket(pair[1], ['inbox'])
			return new Response(null, { status: 101, webSocket: pair[0] })
		}
		const device = request.headers.get('X-Alert-Device')
		if (!device) return new Response(null, { status: 403 })
		const hash = await sha256Hex(device)
		if (!this.ctx.storage.kv.get<Array<string>>('devices')?.includes(hash))
			return new Response(null, { status: 403 })
		const sockets = this.devices()
		if (sockets.length >= 16) return new Response(null, { status: 429 })
		const pair = new WebSocketPair()
		this.ctx.acceptWebSocket(pair[1], [hash])
		pair[1].serializeAttachment({ focused: false, at: Date.now() })
		return new Response(null, {
			status: 101,
			webSocket: pair[0],
			headers: { 'Sec-WebSocket-Protocol': 'kody-alerts' },
		})
	}

	// Old installations have only their device hash as a tag. Inbox listeners
	// must never count as Macs or compete for a notification receipt.
	private devices() {
		return this.ctx
			.getWebSockets()
			.filter((socket) => !this.ctx.getTags(socket).includes('inbox'))
	}

	// Keep only a short-lived lookup, never the private preview. All tabs for
	// this person can redeem the same change. Hibernation drops the lookup,
	// in which case the reader reconciles from its authorized snapshot.
	private readonly changes = new Map<
		string,
		{ orgId: OwnerId; roomId: string; expires: number }
	>()
	inboxChanged(orgId: OwnerId, roomId: string) {
		const sockets = this.ctx.getWebSockets('inbox')
		if (!sockets.length) return
		const now = Date.now()
		for (const [id, item] of this.changes) {
			if (item.expires > now && this.changes.size < 256) break
			this.changes.delete(id)
		}
		const id = crypto.randomUUID()
		this.changes.set(id, { orgId, roomId, expires: now + 30000 })
		for (const socket of sockets) {
			if (socket.readyState === WebSocket.OPEN) socket.send(id)
		}
	}

	changedRoom(id: string) {
		const item = this.changes.get(id)
		return item && item.expires > Date.now()
			? { orgId: item.orgId, roomId: item.roomId }
			: null
	}

	override webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
		if (this.ctx.getTags(socket).includes('inbox')) {
			socket.close(1008, 'Read only')
			return
		}
		if (data === 'focus' || data === 'blur') {
			socket.serializeAttachment({ focused: data === 'focus', at: Date.now() })
			return
		}
		if (typeof data !== 'string' || data.length > 100) return
		const [id, token, status] = data.split(':')
		if (!id || !token) return
		const entry = this.pending.get(id)
		if (entry?.socket === socket && entry.token === token)
			entry.finish(
				status === 'shown' || status === 'away' ? status : 'unavailable',
			)
	}

	override webSocketClose(socket: WebSocket) {
		for (const item of this.pending.values())
			if (item.socket === socket) item.finish('unavailable')
	}

	connected() {
		return this.devices().some((socket) => socket.readyState === WebSocket.OPEN)
	}

	claim(id: string) {
		const entry = this.pending.get(id)
		if (!entry) return null
		const remaining = entry.expires - Date.now()
		return remaining > 0
			? { ...entry.alert, token: entry.token, remaining }
			: null
	}

	// Account alerts never gate email or remote push on a desktop receipt.
	notify(alert: Alert) {
		this.ctx.waitUntil(this.offer(alert, true))
	}
	async offer(alert: Alert, allowIdle: boolean): Promise<Receipt> {
		const candidates = this.devices()
			.filter((socket) => socket.readyState === WebSocket.OPEN)
			.map((socket) => ({
				socket,
				...(socket.deserializeAttachment() as { focused: boolean; at: number }),
			}))
			.sort((a, b) => Number(b.focused) - Number(a.focused) || b.at - a.at)
		let result: Receipt = 'unavailable'
		for (const { socket } of candidates.slice(0, 2)) {
			if (socket.readyState !== WebSocket.OPEN || this.pending.size >= 64)
				continue
			const receipt = await this.attempt(socket, alert, allowIdle)
			if (receipt === 'shown') return receipt
			if (receipt === 'away') result = 'away'
		}
		return result
	}
	private attempt(
		socket: WebSocket,
		alert: Alert,
		allowIdle: boolean,
	): Promise<Receipt> {
		const id = crypto.randomUUID()
		return new Promise<Receipt>((resolve) => {
			const finish = (result: Receipt) => {
				clearTimeout(timer)
				this.pending.delete(id)
				resolve(result)
			}
			const timer = setTimeout(() => finish('unavailable'), 3000)
			this.pending.set(id, {
				socket,
				alert,
				token: crypto.randomUUID(),
				expires: Date.now() + 3000,
				finish,
			})
			try {
				socket.send(JSON.stringify({ id, allowIdle }))
			} catch {
				finish('unavailable')
			}
		})
	}
}
