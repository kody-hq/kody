import { setup, types } from 'xstate'
import type { LifecycleStateOf } from '@kody-internal/shared/state-machine.ts'

export const runDispatchState = setup({
	schemas: {
		events: {
			COMMIT: types<{}>(),
			ABORT: types<{}>(),
			REJECT: types<{}>(),
			SUCCEED: types<{}>(),
			FAIL: types<{}>(),
			CANCEL: types<{}>(),
			LOSE: types<{}>(),
			OFFER: types<{}>(),
		},
	},
}).createMachine({
	id: 'execution_context_runs.state',
	description:
		'Only pending offers can abort or reject. Those offers can retry, and committed runs finish once.',
	initial: 'dispatched',
	states: {
		dispatched: {
			on: {
				COMMIT: { target: 'committed' },
				ABORT: { target: 'aborted' },
				REJECT: { target: 'rejected' },
			},
		},
		committed: {
			on: {
				SUCCEED: { target: 'succeeded' },
				FAIL: { target: 'failed' },
				CANCEL: { target: 'cancelled' },
				LOSE: { target: 'lost' },
			},
		},
		succeeded: { type: 'final' },
		failed: { type: 'final' },
		cancelled: { type: 'final' },
		lost: { type: 'final' },
		rejected: {
			on: {
				OFFER: { target: 'dispatched' },
			},
		},
		aborted: {
			on: {
				OFFER: { target: 'dispatched' },
			},
		},
	},
})

export type RunDispatchState = LifecycleStateOf<typeof runDispatchState>
