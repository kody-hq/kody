import {
	canHandle,
	finalStatesOf,
	sqlSourcesOf,
} from '@kody-internal/shared/state-machine.ts'
import { expect, test } from 'vitest'
import { orgTransferStagingState } from './staging-state.ts'

test('only staging can settle an org transfer', () => {
	const terminal = ['committed', 'aborted'] as const
	expect(finalStatesOf(orgTransferStagingState)).toEqual(terminal)
	for (const event of ['ABORT', 'COMMIT', 'EXPIRE'] as const) {
		expect(sqlSourcesOf(orgTransferStagingState, event)).toBe("('staging')")
		for (const state of terminal)
			expect(canHandle(orgTransferStagingState, state, event)).toBe(false)
	}
})
