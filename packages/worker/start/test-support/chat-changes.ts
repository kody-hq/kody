import { isDeepStrictEqual } from 'node:util'
import { chatRoomActions } from '@kody-internal/shared/org-permissions.ts'
import {
	chatParticipantSchema,
	chatRoomSummarySchema,
	type ChatActor,
	type ChatParticipant,
	type ChatSnapshot,
} from '#universal/kody-chat.ts'

// Values to try for every field of a type. A field added to the type fails
// typecheck here until it has values. `undefined` means the key is missing.
type Values<Shape> = { [Key in keyof Required<Shape>]: Array<Shape[Key]> }

const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
const actor: Values<ChatActor> = {
	id: ['someone-else'],
	kind: ['human', 'agent'],
	username: ['renamed'],
	name: ['Renamed'],
	avatarUrl: ['/profiles/renamed/avatar/two.webp', null, undefined],
	profile: ['Reviewer', null],
	source: ['website', 'oauth', 'package'],
}
const participant: Values<Omit<ChatParticipant, 'actor'>> = {
	botHandle: ['scheduler', undefined],
	activity: [
		{ state: 'typing', expiresAt },
		{ state: 'responding', sequence: 1, threadId: 1, expiresAt },
		undefined,
	],
	online: [true, false],
	stopped: [true, false],
	canControl: [true, false],
}
const room: Values<ChatSnapshot['room']> = {
	id: ['7b0a3f52-6f0c-4f3e-9a55-0c2b8f1d2e4a'],
	name: ['Renamed room'],
	kind: ['room', 'direct'],
	createdAt: ['2026-01-02T03:04:05.000Z'],
	orgSlug: ['elsewhere'],
	href: ['/@elsewhere/-/chat'],
	canWrite: [true, false],
	actions: [
		[],
		...chatRoomActions.map((removed) =>
			chatRoomActions.filter((name) => name !== removed),
		),
	],
	canManage: [true, false],
	canDelete: [true, false, undefined],
	unreadCount: [3, undefined],
}

export const chatChangeFields = {
	actor: Object.keys(actor),
	participant: Object.keys(participant),
	room: Object.keys(room),
	// The schemas, so a test can check that no field is left out at runtime.
	schema: {
		actor: Object.keys(chatParticipantSchema.shape.actor.shape),
		participant: Object.keys(chatParticipantSchema.shape).filter(
			(key) => key !== 'actor',
		),
		room: Object.keys(chatRoomSummarySchema.shape),
	},
}

type ChatChange = {
	// `room.name`, `self.avatarUrl`, `participant.online`, `actor.kind`.
	field: string
	label: string
	// Only a read carries the room and the viewer. A heartbeat carries people.
	heartbeat: boolean
	apply: (server: ChatSnapshot) => void
}

// One step for each value a field can change to, then one that puts the
// original back, for the room, the viewer, each participant and its actor.
export function chatChanges(start: ChatSnapshot): Array<ChatChange> {
	const changes: Array<ChatChange> = []
	function add<Target extends object>(
		kind: string,
		who: string,
		heartbeat: boolean,
		find: (server: ChatSnapshot) => Target,
		values: Partial<Values<Target>>,
	) {
		for (const key of Object.keys(values) as Array<keyof Target & string>) {
			const original = find(start)[key]
			const had = key in find(start)
			let current = original
			const step = (value: Target[typeof key], missing: boolean) => {
				changes.push({
					field: `${kind}.${key}`,
					label: `${who} ${key} → ${missing ? 'missing' : JSON.stringify(value)}`,
					heartbeat,
					apply(server) {
						const target = find(server)
						if (missing) delete target[key]
						else target[key] = structuredClone(value)
					},
				})
				current = value
			}
			for (const value of values[key] ?? [])
				if (!isDeepStrictEqual(value, current)) step(value, value === undefined)
			if (!isDeepStrictEqual(original, current)) step(original, !had)
		}
	}
	add('room', 'room', false, (server) => server.room, room)
	add('self', 'viewer', false, (server) => server.self, actor)
	start.participants.forEach(({ actor: person }, index) => {
		add(
			'participant',
			person.name,
			true,
			({ participants }) => participants[index]!,
			participant,
		)
		add(
			'actor',
			person.name,
			true,
			({ participants }) => participants[index]!.actor,
			actor,
		)
	})
	return changes
}
