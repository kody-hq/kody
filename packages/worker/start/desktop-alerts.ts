import { macAlertMode } from './components/mac-notifications.tsx'
import type { QueryClient } from '@tanstack/react-query'
import { claimDesktopAlert } from '#start/server/notification-settings'
import { chatInboxQuery } from './chat-inbox-query.ts'
import type { DesktopShell } from './desktop-shell.ts'
import { listenForMobileAlerts, parseMobileAlert } from './mobile-alerts.ts'
import { mobileNotificationEvent } from './mobile-shell.ts'

export function connectDesktopAlerts(
	bridge: NonNullable<DesktopShell['alerts']>,
	person: string,
	client: QueryClient,
	navigate: (href: string) => void,
) {
	const stop = listenForMobileAlerts(person, client, navigate)
	let socket: WebSocket | undefined
	let retry: ReturnType<typeof setTimeout> | undefined
	let delay = 1000
	let heartbeat: ReturnType<typeof setTimeout> | undefined
	function ping() {
		clearTimeout(heartbeat)
		if (socket?.readyState !== WebSocket.OPEN) return
		socket.send('ping')
		heartbeat = setTimeout(connect, 15000)
	}
	function focus() {
		if (socket?.readyState === WebSocket.OPEN)
			socket.send(document.hasFocus() ? 'focus' : 'blur')
	}
	async function receive(connection: WebSocket, raw: string) {
		const { id, allowIdle } = JSON.parse(raw) as {
			id: string
			allowIdle: boolean
		}
		const started = Date.now()
		const item = await claimDesktopAlert({
			data: { person, id },
			signal: AbortSignal.timeout(2500),
		})
		if (
			!item ||
			socket !== connection ||
			connection.readyState !== WebSocket.OPEN
		)
			return
		const parsed = parseMobileAlert(item, person, location.origin)
		if (!parsed) return
		// Charge the full request round trip against the server budget. Leave
		// time for the receipt without relying on synchronized device clocks.
		const { token, remaining, ...alert } = item
		const deadline = started + remaining - 350
		if (Date.now() >= deadline) {
			connection.send(id + ':' + token + ':unavailable')
			return
		}
		const mode = macAlertMode(person)
		if (mode !== 'sound' && mode !== 'silent') return
		let result = await bridge.show({
			...alert,
			deadline,
			person,
			allowIdle,
			sound: mode === 'sound',
		})
		if (connection !== socket) return
		if (result === 'foreground' && !document.hidden && Date.now() < deadline) {
			window.dispatchEvent(
				new CustomEvent(mobileNotificationEvent, { detail: alert }),
			)
			result = 'shown'
		} else if (parsed.chat) {
			void client.invalidateQueries({
				queryKey: chatInboxQuery(person, {}).queryKey,
			})
		}
		if (connection.readyState === WebSocket.OPEN)
			connection.send(id + ':' + token + ':' + result)
	}
	function connect() {
		clearTimeout(retry)
		clearTimeout(heartbeat)
		socket?.close()
		const url = new URL('/desktop-alerts', location.origin)
		url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
		url.searchParams.set('person', person)
		const device = localStorage.getItem('kody.mac.device.' + person)
		if (!device) return
		const connection = new WebSocket(url, ['kody-alerts', device])
		socket = connection
		heartbeat = setTimeout(() => connection.close(), 15000)
		connection.onopen = () => {
			delay = 1000
			focus()
			ping()
		}
		connection.onmessage = (event: MessageEvent<string>) => {
			if (connection !== socket) return
			if (event.data === 'pong') {
				clearTimeout(heartbeat)
				heartbeat = setTimeout(ping, 45000)
				return
			}
			void receive(connection, event.data).catch(() => {
				/* no receipt: push falls back to other devices */
			})
		}
		connection.onclose = () => {
			if (socket !== connection) return
			clearTimeout(heartbeat)
			retry = setTimeout(connect, delay + Math.random() * 500)
			delay = Math.min(30000, delay * 2)
		}
	}
	connect()
	window.addEventListener('online', connect)
	window.addEventListener('focus', focus)
	window.addEventListener('blur', focus)
	return () => {
		window.removeEventListener('online', connect)
		window.removeEventListener('focus', focus)
		window.removeEventListener('blur', focus)
		clearTimeout(retry)
		clearTimeout(heartbeat)
		socket?.close()
		socket = undefined
		stop()
	}
}
