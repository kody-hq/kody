import { expect, test } from 'vitest'
import {
	observeSearchSessionCall,
	searchCallsPerSessionMetric,
	searchFollowupEntityLookupsMetric,
} from './search-session-metrics.ts'

test('metric names match the dashboards and the flag hypothesis', () => {
	expect(searchCallsPerSessionMetric).toBe('search_calls_per_session')
	expect(searchFollowupEntityLookupsMetric).toBe(
		'search_followup_entity_lookups',
	)
})

test('an entity lookup after a ranked search counts as a follow-up in that cohort', () => {
	const base = { callerId: 'user-metrics', conversationId: 'conv-1' }
	expect(
		observeSearchSessionCall({ ...base, kind: 'entity', nowMs: 1 }),
	).toEqual({ searchCalls: 0, cohort: null, followupEntityLookup: false })
	expect(
		observeSearchSessionCall({
			...base,
			kind: 'ranked',
			confidentMatchDetail: true,
			nowMs: 2,
		}),
	).toEqual({ searchCalls: 1, cohort: 'on', followupEntityLookup: false })
	expect(
		observeSearchSessionCall({ ...base, kind: 'entity', nowMs: 3 }),
	).toEqual({ searchCalls: 2, cohort: 'on', followupEntityLookup: true })

	expect(
		observeSearchSessionCall({
			callerId: 'user-metrics',
			conversationId: 'conv-2',
			kind: 'ranked',
			nowMs: 4,
		}),
	).toMatchObject({ searchCalls: 1, cohort: 'off' })
	expect(
		observeSearchSessionCall({
			callerId: 'user-other',
			conversationId: 'conv-1',
			kind: 'entity',
			nowMs: 5,
		}),
	).toMatchObject({ searchCalls: 0, followupEntityLookup: false })
})

test('an idle session starts over', () => {
	const base = { callerId: 'user-idle', conversationId: 'conv-idle' }
	observeSearchSessionCall({ ...base, kind: 'ranked', nowMs: 0 })
	expect(
		observeSearchSessionCall({
			...base,
			kind: 'entity',
			nowMs: 31 * 60_000,
		}),
	).toEqual({ searchCalls: 0, cohort: null, followupEntityLookup: false })
})
