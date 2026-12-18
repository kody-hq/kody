import { setup, types } from 'xstate'
import type { LifecycleStateOf } from '@kody-internal/shared/state-machine.ts'

export const publishBuildState = setup({
	schemas: {
		events: { SEAL: types<{}>(), COMMIT: types<{}>(), REJECT: types<{}>() },
	},
}).createMachine({
	id: 'publish_builds.status',
	description:
		'A provider can reject an upload before it seals. Sealed builds can commit or be rejected. Verification can finalize a committed build again or reject it.',
	initial: 'uploading',
	states: {
		uploading: {
			on: { SEAL: { target: 'sealed' }, REJECT: { target: 'rejected' } },
		},
		sealed: {
			on: { COMMIT: { target: 'committed' }, REJECT: { target: 'rejected' } },
		},
		committed: {
			on: { COMMIT: { target: 'committed' }, REJECT: { target: 'rejected' } },
		},
		rejected: { type: 'final' },
	},
})

export type PublishBuildStatus = LifecycleStateOf<typeof publishBuildState>
