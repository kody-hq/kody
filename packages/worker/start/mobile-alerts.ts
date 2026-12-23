import type { ChatInboxData } from '#universal/chat-inbox.ts'
import type { QueryClient } from '@tanstack/react-query'
import { toast } from '#client/toast.ts'
import { authuserParam, stripAccountHint } from '#universal/authuser-link.ts'
import { parseChatFocus } from '#universal/chat-focus.ts'
import { chatInboxQuery } from './chat-inbox-query.ts'
import { mobileNotificationEvent } from './mobile-shell.ts'

export type MobileAlert = {
	id: string
	title: string
	body: string
	href: string
	chat?: { orgSlug: string; room: string; sequence?: number; thread?: number }
}

export function parseMobileAlert(
	data: unknown,
	person: string,
	origin: string,
): MobileAlert | undefined {
	if (
		!data ||
		typeof data !== 'object' ||
		!('url' in data) ||
		typeof data.url !== 'string'
	)
		return
	let url: URL
	try {
		url = new URL(data.url, origin)
	} catch {
		return
	}
	if (
		url.origin !== origin ||
		url.pathname.startsWith('//') ||
		url.searchParams.get(authuserParam) !== person
	)
		return
	url.search = stripAccountHint(url)
	const href = url.pathname + url.search + url.hash
	const slug = /^\/@([\w-]+)\/-\/chat$/.exec(url.pathname)?.[1]
	const room = url.searchParams.get('room')
	const focus = parseChatFocus(url.searchParams.get('focus') ?? '')
	return {
		id: 'id' in data && typeof data.id === 'string' && data.id ? data.id : href,
		title:
			'title' in data && typeof data.title === 'string' && data.title
				? data.title
				: 'Kody',
		body: 'body' in data && typeof data.body === 'string' ? data.body : '',
		href,
		...(slug &&
			room && {
				chat: {
					orgSlug: slug,
					room,
					sequence: focus?.message,
					thread: focus?.thread,
				},
			}),
	}
}

// Only keep foreground alerts in memory for this signed-in session.
const empty: Array<MobileAlert> = []
let recent = empty
let owner: string | null = null
const listeners = new Set<() => void>()
export function subscribeAlerts(listener: () => void) {
	listeners.add(listener)
	return () => {
		listeners.delete(listener)
	}
}
export function recentAlerts(person: string | null) {
	return person && owner === person ? recent : empty
}
function publish(items: Array<MobileAlert>) {
	recent = items
	for (const listener of listeners) listener()
}
export const showAlertsEvent = 'kody:show-alerts'
export function showAlerts(item?: MobileAlert) {
	toast.dismiss(toastId)
	window.dispatchEvent(new CustomEvent(showAlertsEvent, { detail: item }))
}
const toastId = 'mobile-alert'
let shown: MobileAlert | undefined
export function dismissAlert(item?: MobileAlert) {
	if (!item || item === shown) {
		toast.dismiss(toastId)
		shown = undefined
	}
	publish(item ? recent.filter((a) => a !== item) : empty)
}
export function listenForMobileAlerts(
	person: string,
	client: QueryClient,
	navigate: (href: string) => void,
) {
	owner = person
	const delivered = new Set<string>()
	const queryKey = chatInboxQuery(person, {}).queryKey
	function receive(event: Event) {
		const item = parseMobileAlert(
			(event as CustomEvent<unknown>).detail,
			person,
			location.origin,
		)
		if (!item || document.hidden || delivered.has(item.id)) return
		delivered.add(item.id)
		if (delivered.size > 100) delivered.delete(delivered.values().next().value!)
		if (item.chat) {
			void client.invalidateQueries({ queryKey })
			const target = item.chat
			const conversation = client
				.getQueryData<ChatInboxData>(queryKey)
				?.rooms.find(
					(room) => room.id === target.room && room.orgSlug === target.orgSlug,
				)
			if (conversation) item.title = conversation.name
			const row =
				target.sequence &&
				document.getElementById(
					(target.thread ? 'thread' : 'chat') + '-message-' + target.sequence,
				)
			if (
				row &&
				new URL(location.href).searchParams.get('room') === target.room
			) {
				const rect = row.getBoundingClientRect()
				const log = row.closest('[role=log]')?.getBoundingClientRect()
				if (
					log &&
					rect.height > 0 &&
					rect.top >= log.top &&
					rect.bottom <= log.bottom
				)
					return
			}
		}
		publish(
			[
				item,
				...recent.filter((other) =>
					item.chat ? other.href !== item.href : other.id !== item.id,
				),
			].slice(0, 40),
		)
		shown = item
		toast.info(item.title, {
			id: toastId,
			description: item.body,
			duration: 6500,
			action: item.chat?.sequence
				? { label: 'Reply', onClick: () => showAlerts(item) }
				: undefined,
			open: () => {
				dismissAlert(item)
				navigate(item.href)
			},
		})
	}
	window.addEventListener(mobileNotificationEvent, receive)
	return () => {
		window.removeEventListener(mobileNotificationEvent, receive)
		owner = null
		dismissAlert()
	}
}
