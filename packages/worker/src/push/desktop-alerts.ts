import { DurableObject } from 'cloudflare:workers'

type Alert = { id: string; title: string; body: string; url: string }
type Receipt = 'shown' | 'away' | 'unavailable'

/** One rendezvous per person. No messages or session credentials at rest.
 * Sockets carry only a random offer ID. A fresh authenticated request under
 * the same account is required to retrieve the alert and its receipt token.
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
			finish: (result: Receipt) => void
		}
	>()

	override fetch(request: Request) {
		if (request.headers.get('Upgrade') !== 'websocket')
			return new Response(null, { status: 400 })
		const sockets = this.ctx.getWebSockets()
		if (sockets.length >= 16) return new Response(null, { status: 429 })
		const pair = new WebSocketPair()
		this.ctx.acceptWebSocket(pair[1])
		pair[1].serializeAttachment({ focused: false, at: Date.now() })
		return new Response(null, { status: 101, webSocket: pair[0] })
	}

	override webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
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
		return this.ctx
			.getWebSockets()
			.some((socket) => socket.readyState === WebSocket.OPEN)
	}

	claim(id: string) {
		const entry = this.pending.get(id)
		return entry ? { ...entry.alert, token: entry.token } : null
	}

	async offer(alert: Alert, allowIdle: boolean): Promise<Receipt> {
		const [best] = this.ctx
			.getWebSockets()
			.filter((socket) => socket.readyState === WebSocket.OPEN)
			.map((socket) => ({
				socket,
				...(socket.deserializeAttachment() as { focused: boolean; at: number }),
			}))
			.sort((a, b) => Number(b.focused) - Number(a.focused) || b.at - a.at)
		if (!best || this.pending.size >= 64) return 'unavailable'
		const { socket } = best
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
