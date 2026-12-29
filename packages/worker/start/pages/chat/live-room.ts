import {
	collectionOptions,
	DbClient,
	useLiveQuery,
	type SyncConfig,
} from '@tanstack/react-db'
import { useMemo } from 'react'
import type { ChatEvent, ChatParticipant } from '#universal/kody-chat.ts'
import type { ChatSession } from './session.ts'

// One roster per room session. The transport merges avatars and activity with
// presence frames before publishing. Never share a roster across sessions.
function createRoom(session: ChatSession) {
	type Row = { id: string; position: number; participant: ChatParticipant }
	const source = collectionOptions<Row>({
		id: 'chat-presence',
		getKey: (row) => row.id,
		gcTime: 0,
		sync: {
			sync: ({ begin, write, commit, markReady }) => {
				let previous: Array<ChatParticipant> | undefined
				function receive() {
					const { snapshot, connection } = session.read()
					const people =
						connection === 'ended' ? undefined : snapshot.participants
					if (people === previous) return
					previous = people
					begin({ snapshot: true })
					people?.forEach((participant, position) =>
						write({
							type: 'insert',
							value: { id: participant.actor.id, position, participant },
						}),
					)
					commit()
				}
				const unsubscribe = session.subscribe(receive)
				receive()
				markReady()
				return () => {
					unsubscribe()
				}
			},
		} satisfies SyncConfig<Row>,
	})
	// ChatSession orders socket frames and acknowledgements, fills cursor gaps
	// and folds edits into their original messages. Publish each resulting
	// window atomically so a backfill cannot duplicate a live message.
	type Item = { sequence: number; event: ChatEvent }
	const timeline = collectionOptions<Item>({
		id: 'chat-timeline',
		getKey: (item) => item.sequence,
		gcTime: 0,
		sync: {
			sync: ({ begin, write, commit, markReady }) => {
				let last: Array<ChatEvent> | undefined
				let known = new Map<number, ChatEvent>()
				function receive() {
					const { snapshot, connection } = session.read()
					const events = connection === 'ended' ? undefined : snapshot.events
					if (events === last) return
					last = events
					const next = new Map(events?.map((event) => [event.sequence, event]))
					begin()
					for (const key of known.keys())
						if (!next.has(key)) write({ type: 'delete', key })
					for (const [sequence, event] of next) {
						if (known.get(sequence) === event) continue
						write({
							type: known.has(sequence) ? 'update' : 'insert',
							value: { sequence, event },
						})
					}
					commit()
					known = next
				}
				const unsubscribe = session.subscribe(receive)
				receive()
				markReady()
				return () => {
					unsubscribe()
				}
			},
		} satisfies SyncConfig<Item>,
	})
	return { source, timeline, client: new DbClient() }
}

// Each session owns its DbClient, so fixed query keys stay local to the room
// and avoid rebuilding the query identity on every socket update.
const rooms = new WeakMap<ChatSession, ReturnType<typeof createRoom>>()
function roomFor(session: ChatSession) {
	let room = rooms.get(session)
	if (!room) {
		room = createRoom(session)
		rooms.set(session, room)
	}
	return room
}

export const useLiveTimeline: typeof useClientLiveTimeline = import.meta.env.SSR
	? (_session, initial) => initial
	: useClientLiveTimeline

function useClientLiveTimeline(
	session: ChatSession,
	initial: Array<ChatEvent>,
) {
	const { timeline, client } = roomFor(session)
	const { data, isReady } = useLiveQuery({
		client,
		queryKey: ['chat-timeline'],
		query: (q) =>
			q.from({ item: timeline }).orderBy(({ item }) => item.sequence, 'asc'),
	})
	return useMemo(
		() => (isReady ? data.map((item) => item.event) : initial),
		[isReady, data, initial],
	)
}

export const useLiveParticipants: typeof useClientLiveParticipants = import.meta
	.env.SSR
	? (_session, initial) => orderParticipants(initial)
	: useClientLiveParticipants

function useClientLiveParticipants(
	session: ChatSession,
	initial: Array<ChatParticipant>,
) {
	const { source, client } = roomFor(session)
	const { data, isReady } = useLiveQuery({
		client,
		queryKey: ['chat-presence'],
		query: (q) =>
			q
				.from({ row: source })
				.orderBy(({ row }) => row.participant.online, 'desc')
				.orderBy(({ row }) => row.position, 'asc'),
	})
	return isReady
		? data.map((row) => row.participant)
		: orderParticipants(initial)
}

function orderParticipants(initial: Array<ChatParticipant>) {
	return initial.slice().sort((a, b) => Number(b.online) - Number(a.online))
}
