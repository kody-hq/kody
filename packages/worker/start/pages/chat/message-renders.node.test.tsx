// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type * as reactQuery from '@tanstack/react-query'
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
import { ChatLinkDrafts, useChatLeaveGuard } from './chat-link.tsx'
import { ChatDrafts } from './drafts.ts'
import { messageText } from './mentions.tsx'
import { PreviewCard } from './link-card.tsx'
import { useSameEntries } from './shared.tsx'
import {
	chatChangeFields,
	chatChanges,
} from '../../test-support/chat-changes.ts'
import type * as messageSheet from './message-sheet.tsx'

const { action, read, rendered, keep } = vi.hoisted(() => ({
	action: vi.fn<() => Promise<ChatActionResult>>(),
	read: vi.fn<(input: { data: { after?: number } }) => Promise<ChatSnapshot>>(),
	rendered: { messages: 0 },
	// Off, the session replaces every object on every read and heartbeat, as
	// it did before it kept equal ones.
	keep: { equal: true },
}))
vi.mock('@tanstack/react-query', async (original) => {
	const query = await original<typeof reactQuery>()
	return {
		...query,
		replaceEqualDeep: (previous: unknown, next: unknown) =>
			keep.equal ? query.replaceEqualDeep(previous, next) : next,
	}
})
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
async function openRoom(settleMs = 20, link?: string) {
	const drafts = new ChatDrafts()
	const server: ChatSnapshot = {
		room: room(),
		// The viewer arrives apart from their entry in the roster.
		self: { ...mira },
		participants: [mira, sam, planner].map(participant),
		events: [
			{
				...message(1, sam),
				...(link && { text: link }),
				reactions: [{ emoji: '👍', by: [mira.id, sam.id] }],
			},
			{
				...message(2, planner),
				question: { to: 'mira', choices: ['Yes', 'No'] },
			},
			message(3, mira),
		],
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
	let open = true
	function close() {
		if (!open) return
		open = false
		act(() => root.unmount())
		container.remove()
		vi.unstubAllGlobals()
	}
	onTestFinished(close)
	// A read settles over several promise turns before the session publishes.
	const settle = () =>
		act(async () => {
			await new Promise((resolve) => setTimeout(resolve, settleMs))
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
				keptDrafts={drafts}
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
		drafts,
		close,
		// Element ids come from a counter that differs between two pages.
		html: (nodes: Array<Element> = [container]) =>
			nodes
				.map((node) => node.outerHTML)
				.join('\n')
				.replace(/_r_[0-9a-z]+_/g, '_id_'),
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

test('every field of the room, the viewer and each person reaches the page as it did before equal objects were kept', async () => {
	// A field added to a schema must get values to try.
	for (const kind of ['actor', 'participant', 'room'] as const)
		expect(chatChangeFields[kind].toSorted()).toEqual(
			chatChangeFields.schema[kind].toSorted(),
		)

	// Changes one field at a time and records the page after the heartbeat
	// and after the read that carry it.
	async function play(equal: boolean) {
		keep.equal = equal
		onTestFinished(() => {
			keep.equal = true
		})
		const chat = await openRoom(1)
		const pages: Array<{ label: string; field: string; page: string }> = []
		const shown = new Set<string>()
		for (const change of chatChanges(chat.server)) {
			const rows = chat.html(chat.rows())
			change.apply(chat.server)
			if (change.heartbeat) {
				await chat.during(chat.presence)
				pages.push({
					label: change.label + ', heartbeat',
					field: change.field,
					page: chat.html(),
				})
			}
			await chat.during(() => {
				document.dispatchEvent(new Event('visibilitychange'))
				chat.connect()
			})
			pages.push({
				label: change.label + ', read',
				field: change.field,
				page: chat.html(),
			})
			if (chat.html(chat.rows()) !== rows) shown.add(change.field)
		}
		chat.close()
		return { pages, shown: [...shown].toSorted() }
	}
	const before = await play(false)
	const after = await play(true)
	expect(after.pages).toHaveLength(before.pages.length)
	for (const [index, page] of after.pages.entries())
		expect(page).toEqual(before.pages[index])
	// The fields a message row displays. Each of them changed a row above.
	expect(after.shown).toEqual(before.shown)
	expect(after.shown).toMatchInlineSnapshot(`
		[
		  "actor.avatarUrl",
		  "actor.id",
		  "actor.kind",
		  "actor.name",
		  "actor.profile",
		  "actor.source",
		  "actor.username",
		  "participant.botHandle",
		  "participant.stopped",
		  "room.actions",
		  "room.canWrite",
		  "self.id",
		  "self.kind",
		  "self.username",
		]
	`)
}, 120_000)

test('a lookup with the same entries is kept, and any other lookup is passed on as it is', async () => {
	const one = { name: 'one' }
	const lookups: Array<Map<string, unknown>> = [
		new Map([['a', one]]),
		new Map([['a', one]]),
		new Map([['a', { name: 'one' }]]),
		new Map<string, unknown>([
			['a', one],
			['b', undefined],
		]),
		new Map<string, unknown>([
			['b', undefined],
			['a', one],
		]),
		// The same size, and a missing key reads the same as an empty value.
		new Map<string, unknown>([
			['a', one],
			['c', undefined],
		]),
		new Map<string, unknown>([['a', one]]),
		new Map(),
		new Map(),
		new Map([['a', 'one']]),
		new Map([['a', 'one']]),
		new Map([['a', 'two']]),
	]
	const kept = [
		false,
		true,
		false,
		false,
		true,
		false,
		false,
		false,
		true,
		false,
		true,
		false,
	]
	const seen: Array<Map<string, unknown>> = []
	function Lookup({ next }: { next: Map<string, unknown> }) {
		seen.push(useSameEntries(next))
		return null
	}
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	const root = createRoot(document.createElement('div'))
	onTestFinished(() => {
		act(() => root.unmount())
		vi.unstubAllGlobals()
	})
	let previous: Map<string, unknown> | undefined
	for (const [index, next] of lookups.entries()) {
		await act(async () => root.render(<Lookup next={next} />))
		const lookup = seen.at(-1)!
		expect({ index, kept: lookup === previous }).toEqual({
			index,
			kept: kept[index],
		})
		expect([...lookup].toSorted()).toStrictEqual([...next].toSorted())
		previous = lookup
	}
})

test('desktop chat keeps local links in the current window', async () => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	const container = document.createElement('div')
	const root = createRoot(container)
	onTestFinished(() => {
		act(() => root.unmount())
		vi.unstubAllGlobals()
	})
	const file = window.location.origin + '/@team/-/files?file=123#details'
	const external = 'https://example.org/docs'
	const page = window.location.origin + '/docs'
	const drafts = new ChatDrafts()
	function Work({ active }: { active: boolean }) {
		useChatLeaveGuard(active)
		return null
	}
	async function targets(recording = false, editing = false) {
		await act(async () =>
			root.render(
				<ChatLinkDrafts value={drafts}>
					<Work active={recording} />
					<Work active={editing} />
					{messageText(file + ' ' + external)}
					<PreviewCard href={page} target={{ kind: 'web', url: page }} />
				</ChatLinkDrafts>,
			),
		)
		return Array.from(container.querySelectorAll('a'), (a) => [
			a.href,
			a.target,
		])
	}
	expect(await targets()).toEqual([
		[file, '_blank'],
		[external, '_blank'],
		[page, '_blank'],
	])
	vi.stubGlobal('kodyDesktop', {
		version: 1,
		navigation: { initialState: { browserSections: ['docs'] } },
	})
	expect(await targets(true, true)).toEqual([
		[file, '_self'],
		[external, '_blank'],
		[page, '_blank'],
	])
	const confirm = vi.fn(() => false)
	vi.stubGlobal('confirm', confirm)
	const click = () =>
		container
			.querySelector('a')!
			.dispatchEvent(
				new MouseEvent('click', { bubbles: true, cancelable: true }),
			)
	expect(click()).toBe(false)
	await targets(false, true)
	expect(click()).toBe(false)
	await targets(true, false)
	expect(click()).toBe(false)
	await targets()
	expect(drafts.hasUnsentWork()).toBe(false)
	expect(confirm).toHaveBeenCalledTimes(3)
})

test('a message jump skips the leave prompt only within the current chat document', async () => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
	vi.stubGlobal('kodyDesktop', { version: 1 })
	const confirm = vi.fn(() => false)
	vi.stubGlobal('confirm', confirm)
	const container = document.createElement('div')
	const root = createRoot(container)
	const original = window.location.href
	onTestFinished(() => {
		act(() => root.unmount())
		window.history.replaceState(null, '', original)
		vi.unstubAllGlobals()
	})
	const chat = window.location.origin + '/@studio/-/chat?room=1'
	window.history.replaceState(null, '', chat + '#chat-message-1')
	const drafts = new ChatDrafts()
	const finish = drafts.trackChange()
	await act(async () =>
		root.render(
			<ChatLinkDrafts value={drafts}>
				{messageText(
					[chat + '#chat-message-2', chat + '2#chat-message-2', chat].join(' '),
				)}
			</ChatLinkDrafts>,
		),
	)
	// Observe React's decision before suppressing the browser's default action.
	const prevented: Array<boolean> = []
	container.addEventListener('click', (event) => {
		prevented.push(event.defaultPrevented)
		event.preventDefault()
	})
	for (const link of container.querySelectorAll('a')) link.click()
	expect(prevented).toEqual([false, true, true])
	expect(confirm).toHaveBeenCalledTimes(2)
	finish()
})

test('canceling a desktop file link preserves thread drafts and retry identity', async () => {
	vi.stubGlobal('kodyDesktop', { version: 1 })
	const confirm = vi.fn(() => false)
	vi.stubGlobal('confirm', confirm)
	const { drafts, server, row } = await openRoom(
		20,
		window.location.origin + '/@studio/-/files?file=123',
	)
	const link = row(1).querySelector('a[target="_self"]')!
	const click = () => {
		const event = new MouseEvent('click', { bubbles: true, cancelable: true })
		link.dispatchEvent(event)
		return event.defaultPrevented
	}
	drafts.save(server, 2, {
		text: 'Unsent',
		files: [],
		bindings: new Map(),
		question: null,
		reply: null,
		retry: { clientId: null, offsets: new Map() },
	})
	expect(click()).toBe(true)
	expect(drafts.read(server, 2)?.text).toBe('Unsent')
	const box = drafts.outbox(server)
	drafts.save(server, 2, { ...drafts.read(server, 2)!, text: '' })
	expect(drafts.hasUnsentWork()).toBe(false)
	box.items.set('original', {
		id: 'original',
		at: 1,
		text: 'Retry',
		error: 'Offline',
	})
	expect(click()).toBe(true)
	expect(drafts.outbox(server)).toBe(box)
	expect(box.items.get('original')?.id).toBe('original')
	expect(confirm).toHaveBeenCalledTimes(2)
})
