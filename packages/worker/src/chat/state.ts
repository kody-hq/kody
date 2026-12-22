import { setup, types } from 'xstate'
import {
	canHandle,
	nextState,
	type LifecycleStateOf,
} from '@kody-internal/shared/state-machine.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'

/** A pause leaves history readable. Each person releases only their own hold. */
export const roomState = setup({
	schemas: {
		events: {
			publish: types<{}>(),
			pause: types<{}>(),
			resume: types<{}>(),
			delete: types<{}>(),
		},
	},
}).createMachine({
	id: 'chat.room',
	initial: 'open',
	states: {
		open: {
			on: {
				publish: { target: 'open' },
				pause: { target: 'paused' },
				delete: { target: 'deleted' },
			},
		},
		paused: {
			on: { resume: { target: 'open' }, delete: { target: 'deleted' } },
		},
		deleted: { type: 'final' },
	},
})

export const participantState = setup({
	schemas: {
		events: {
			join: types<{}>(),
			leave: types<{}>(),
			stop: types<{}>(),
			allow: types<{}>(),
		},
	},
}).createMachine({
	id: 'chat.participant',
	initial: 'away',
	states: {
		away: { on: { join: { target: 'joined' }, stop: { target: 'stopped' } } },
		joined: { on: { leave: { target: 'away' }, stop: { target: 'stopped' } } },
		stopped: { on: { allow: { target: 'away' } } },
	},
})

export type ParticipantState = LifecycleStateOf<typeof participantState>
export type RoomState = LifecycleStateOf<typeof roomState>

export function transitionParticipant(
	from: ParticipantState,
	type: 'join' | 'leave' | 'stop' | 'allow',
) {
	if (!canHandle(participantState, from, type)) {
		throw new McpCallerError(
			from === 'stopped'
				? 'This bot has been stopped by its owner or the room manager.'
				: 'That participant is already in the requested state.',
		)
	}
	return nextState(participantState, from, { type })
}

export function transitionRoom(
	from: RoomState,
	type: 'publish' | 'pause' | 'resume' | 'delete',
) {
	if (!canHandle(roomState, from, type)) {
		throw new McpCallerError(
			from === 'deleted'
				? 'This room has been deleted.'
				: from === 'paused'
					? 'Communication is paused in this room.'
					: 'This room is already open.',
		)
	}
	return nextState(roomState, from, { type })
}
