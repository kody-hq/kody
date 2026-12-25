// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, onTestFinished, test, vi } from 'vitest'
import { chatRoomActions } from '@kody-internal/shared/org-permissions.ts'
import type {
	ChatActionResult,
	ChatActor,
	ChatFrame,
	ChatMessage,
	ChatParticipant,
	ChatSnapshot,
} from '#universal/kody-chat.ts'
import { ChatPage } from '../chat.tsx'
import type * as messageSheet from './message-sheet.tsx'

const { action, read, rendered } = vi.hoisted(() => ({
	action: vi.fn<() => Promise<ChatActionResult>>(),
	read: vi.fn<(input: { data: { after?: number } }) => Promise<ChatSnapshot>>(),
	rendered: { messages: 0 },
}))
vi.mock('#start/server/chat', () => ({
	chatAction: action,
	readChat: read,
	listChat: vi.fn(),
}))
// Only a message row arms a long press, once each time it renders.
vi.mock('./message-sheet.tsx', async (original) => {
	const sheet = await original<typeof messageSheet>()
	return {
		...sheet,
		useLongPress(onLongPress: () => void) {
			rendered.messages++
			return sheet.useLongPress(onLongPress)
		},
	}
})

const at = '2026-07-04T12:45:00.000Z'
const mira: ChatActor = {
	id: 'mira',
	name: 'Mira',
	kind: 'human',
	username: 'mira',
	avatarUrl: '/profiles/mira/avatar/one.webp',
	profile: null,
	source: 'website',
}
const sam: ChatActor = {
	...mira,
	id: 'sam',
	name: 'Sam',
	username: 'sam',
	avatarUrl: '/profiles/sam/avatar/one.webp',
}
const planner: ChatActor = {
	id: 'planner',
	name: 'Planner',
	kind: 'agent',
	username: 'mira',
	profile: 'Planner',
	source: 'oauth',
}

function message(sequence: number, actor: ChatActor): ChatMessage {
	return {
		type: 'message',
		sequence,
		actor,
		at,
		text: `Note ${sequence}`,
		trust: 'untrusted',
		attachments: [],
		// A reply repeats the author instead of joining the row above.
		replyTo: sequence > 1 ? 1 : null,
		answer: null,
		question: null,
		reactions: [],
		clientId: null,
	}
}

function participant(actor: ChatActor): ChatParticipant {
	return {
		actor,
		online: true,
		stopped: false,
		canControl: actor.kind === 'agent',
		...(actor.kind === 'agent' && { botHandle: 'planner' }),
	}
}

const roomId = '51a892a8-96d1-40e5-a3e5-473556a66856'
function room(
	actions: ChatSnapshot['room']['actions'] = [...chatRoomActions],
): ChatSnapshot['room'] {
	return {
		id: roomId,
		name: 'Release planning',
		kind: 'room',
		orgSlug: 'studio',
		createdAt: at,
		href: `/@studio/-/chat?room=${roomId}`,
		actions,
		canManage: false,
		canDelete: false,
		canWrite: actions.includes('write'),
	}
}

// The server's view of the room. Every read and frame serializes it again,
// so the page receives new objects each time, as it does from the network.
async function openRoom() {
	const server: ChatSnapshot = {
		room: room(),
		self: mira,
		participants: [mira, sam, planner].map(participant),
		events: [message(1, sam), message(2, planner), message(3, mira)],
		cursor: 3,
		hasMore: false,
		paused: false,
		canResume: false,
		trustedActorIds: [],
		teamSlugs: ['design'],
		notificationMode: 'mentions',
		unreadCount: 0,
	}
	const sent = (): ChatSnapshot => structuredClone(server)
	read.mockImplementation(async ({ data }) => ({
		...sent(),
		events: sent().events.filter((event) => event.sequence > (data.after ?? 0)),
	}))
	const sockets: Array<Socket> = []
	class Socket {
		static OPEN = 1
		readyState = 0
		onopen?: () => void
		onclose?: (event: { code: number }) => void
		onmessage?: (event: { data: string }) => void
		constructor() {
			sockets.push(this)
		}
		close() {
			this.readyState = 3
		}
	}
	vi.stubGlobal('WebSocket', Socket)
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	const container = document.body.appendChild(document.createElement('div'))
	const root = createRoot(container)
	onTestFinished(() => {
		act(() => root.unmount())
		container.remove()
		vi.unstubAllGlobals()
	})
	// A read settles over several promise turns before the session publishes.
	const settle = () =>
		act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20))
		})
	const frame = (frame: ChatFrame) =>
		sockets.at(-1)!.onmessage?.({ data: JSON.stringify(frame) })
	function connect() {
		const socket = sockets.at(-1)!
		socket.readyState = 1
		socket.onopen?.()
		frame({ type: 'sync', cursor: server.cursor })
		frame({ type: 'presence', participants: sent().participants })
	}
	await act(async () => {
		root.render(
			<ChatPage
				canCreate
				canDirect
				orgSlug="studio"
				roomId={roomId}
				initialRooms={[server.room]}
				initialSnapshot={sent()}
				selectRoom={() => {}}
			/>,
		)
	})
	await act(async () => connect())
	await settle()
	const rows = () => [
		...container.querySelectorAll<HTMLElement>('article[id^="chat-message-"]'),
	]
	expect(rows()).toHaveLength(3)
	return {
		server,
		rows,
		row: (sequence: number) =>
			container.querySelector<HTMLElement>('#chat-message-' + sequence)!,
		// Runs one event and reports how many message rows rendered for it.
		async during(event: () => void) {
			const reads = read.mock.calls.length
			rendered.messages = 0
			await act(async () => event())
			await settle()
			return {
				messages: rendered.messages,
				reads: read.mock.calls.length - reads,
			}
		},
		presence: () =>
			frame({ type: 'presence', participants: sent().participants }),
		drop() {
			const socket = sockets.at(-1)!
			socket.close()
			socket.onclose?.({ code: 1006 })
		},
		connect,
	}
}

test('a heartbeat, a read, a tab focus and a reconnect that change nothing render no message', async () => {
	const chat = await openRoom()

	// Someone starts typing: the roster changes, the people in it do not.
	chat.server.participants[1]!.activity = {
		state: 'typing',
		expiresAt: new Date(Date.now() + 8_000).toISOString(),
	}
	expect(await chat.during(chat.presence)).toEqual({ messages: 0, reads: 0 })
	expect(document.body.textContent).toContain('Sam is typing')
	delete chat.server.participants[1]!.activity
	expect(await chat.during(chat.presence)).toEqual({ messages: 0, reads: 0 })
	// The room alarm repeats the same roster every minute.
	expect(await chat.during(chat.presence)).toEqual({ messages: 0, reads: 0 })

	// Returning to the tab reopens the socket and reads the room again.
	const focus = await chat.during(() => {
		document.dispatchEvent(new Event('visibilitychange'))
		chat.connect()
	})
	expect(focus.reads).toBeGreaterThan(0)
	expect(focus.messages).toBe(0)

	const online = await chat.during(() => {
		window.dispatchEvent(new Event('online'))
		chat.connect()
	})
	expect(online.reads).toBeGreaterThan(0)
	expect(online.messages).toBe(0)

	// A dropped socket falls back to a read while it reconnects.
	const dropped = await chat.during(chat.drop)
	expect(dropped.reads).toBeGreaterThan(0)
	expect(dropped.messages).toBe(0)
})

test('a change to a person, the roster or the room reaches the messages already on screen', async () => {
	const chat = await openRoom()
	const { server } = chat
	const photo = (sequence: number) =>
		chat.row(sequence).querySelector('img')?.getAttribute('src')
	const mention = (sequence: number) =>
		chat
			.row(sequence)
			.querySelector('button[aria-label^="Mention "]')
			?.getAttribute('aria-label')
	const tools = (sequence: number) =>
		[...chat.row(sequence).querySelectorAll('button[aria-label]')].map(
			(button) => button.getAttribute('aria-label'),
		)
	expect(photo(1)).toBe(sam.avatarUrl)
	expect(mention(1)).toBe('Mention @sam')
	expect(mention(2)).toBe('Mention @planner')
	expect(tools(1)).toContain('Add reaction')

	// A heartbeat carries a new photo and a new display name.
	server.participants[1]!.actor = {
		...sam,
		name: 'Samira',
		avatarUrl: '/profiles/sam/avatar/two.webp',
	}
	expect((await chat.during(chat.presence)).messages).toBeGreaterThan(0)
	expect(photo(1)).toBe('/profiles/sam/avatar/two.webp')
	expect(chat.row(1).getAttribute('aria-label')).toContain('Samira, human')

	// A bot is renamed, then stopped: a stopped bot can't be mentioned.
	server.participants[2]!.botHandle = 'scheduler'
	await chat.during(chat.presence)
	expect(mention(2)).toBe('Mention @scheduler')
	server.participants[2]!.stopped = true
	await chat.during(chat.presence)
	expect(mention(2)).toBeUndefined()

	// Someone leaves, then joins again.
	const [member] = server.participants.splice(1, 1)
	await chat.during(chat.presence)
	expect(mention(1)).toBeUndefined()
	server.participants.push(member!)
	await chat.during(chat.presence)
	expect(mention(1)).toBe('Mention @sam')

	// A read brings the viewer's own new name and narrower room permissions.
	server.self = { ...mira, name: 'Mira K' }
	server.participants[0]!.actor = server.self
	server.room = room(chatRoomActions.filter((name) => name !== 'react'))
	await chat.during(() => {
		document.dispatchEvent(new Event('visibilitychange'))
		chat.connect()
	})
	expect(chat.row(3).getAttribute('aria-label')).toContain('Mira K, human, you')
	expect(tools(1)).not.toContain('Add reaction')
	expect(tools(1)).toContain('Reply to Samira')
})
