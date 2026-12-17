import { setup, types } from 'xstate'
import {
	finalStatesOf,
	sqlSourcesOf,
	sqlStatesOf,
	type LifecycleStateOf,
} from '@kody-internal/shared/state-machine.ts'

export const orgTransferStagingState = setup({
	schemas: {
		events: {
			ABORT: types<{}>(),
			COMMIT: types<{}>(),
			EXPIRE: types<{}>(),
		},
	},
}).createMachine({
	id: 'org_transfer_staging.state',
	description:
		'Staging commits after verification or aborts explicitly or on expiry. Cleanup records progress separately without changing the outcome.',
	initial: 'staging',
	states: {
		staging: {
			on: {
				ABORT: { target: 'aborted' },
				COMMIT: { target: 'committed' },
				EXPIRE: { target: 'aborted' },
			},
		},
		committed: { type: 'final' },
		aborted: { type: 'final' },
	},
})

export type OrgTransferStagingState = LifecycleStateOf<
	typeof orgTransferStagingState
>

export const orgTransferStagingAbortSources = sqlSourcesOf(
	orgTransferStagingState,
	'ABORT',
)
export const orgTransferStagingCommitSources = sqlSourcesOf(
	orgTransferStagingState,
	'COMMIT',
)
export const orgTransferStagingExpirySources = sqlSourcesOf(
	orgTransferStagingState,
	'EXPIRE',
)
export const orgTransferStagingTerminalStates = sqlStatesOf(
	orgTransferStagingState,
	finalStatesOf(orgTransferStagingState),
)
