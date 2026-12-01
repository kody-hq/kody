import { expect, test } from 'vitest'
import {
	buildRunLocations,
	runLocationErrorRate,
	runLocationsDangerErrorRate,
	splitRunLocationContexts,
	type RunLocationCount,
} from './run-locations.ts'

const count = (
	ranOn: string,
	value: number,
	extra: Partial<RunLocationCount> = {},
): RunLocationCount => ({
	ranOn,
	status: 'success',
	fallbackFrom: '',
	fallbackReason: '',
	name: '',
	count: value,
	...extra,
})

test('contexts sort by runs, cloud and local stay out of the ranked list', () => {
	const locations = buildRunLocations({
		contexts: [
			{ id: 'ctx-a', name: 'alpha', offline: false },
			{ id: 'ctx-b', name: 'bravo', offline: true },
			{ id: 'ctx-idle', name: 'idle', offline: false },
		],
		counts: [
			count('context:ctx-a', 3),
			count('context:ctx-b', 9),
			count('context:ctx-b', 1, { status: 'error' }),
			count('context:ctx-gone', 2, { name: 'retired' }),
			count('local', 4),
			count('cloud', 40),
		],
	})
	expect(locations.contexts.map((row) => [row.name, row.runs])).toEqual([
		['bravo', 10],
		['alpha', 3],
		['retired', 2],
		['idle', 0],
	])
	expect(locations.contexts[0]).toMatchObject({ offline: true, errors: 1 })
	expect(locations).toMatchObject({
		hasContexts: true,
		totalRuns: 59,
		maxRuns: 40,
		local: { runs: 4 },
		cloud: { runs: 40 },
	})
})

test('fallbacks count on cloud and note the context that passed', () => {
	const locations = buildRunLocations({
		contexts: [{ id: 'ctx-a', name: 'alpha', offline: true }],
		counts: [
			count('cloud', 5),
			count('cloud', 3, { fallbackFrom: 'ctx-a', fallbackReason: 'offline' }),
			count('cloud', 1, { fallbackFrom: 'ctx-a', fallbackReason: 'busy' }),
			count('context:ctx-a', 2),
		],
	})
	expect(locations.cloud).toMatchObject({
		runs: 9,
		fallbackRuns: 4,
		fallbackSources: 1,
		fallbackFromName: 'alpha',
		fallbackReason: 'unavailable',
	})
	expect(locations.contexts[0]).toMatchObject({
		runs: 2,
		fellBackToCloud: 4,
		fallbackReason: 'unavailable',
	})
	expect(locations.totalRuns).toBe(11)
})

test('fallbacks from several contexts do not name one of them', () => {
	const locations = buildRunLocations({
		contexts: [
			{ id: 'ctx-a', name: 'alpha', offline: true },
			{ id: 'ctx-b', name: 'bravo', offline: true },
		],
		counts: [
			count('cloud', 2, { fallbackFrom: 'ctx-a', fallbackReason: 'offline' }),
			count('cloud', 1, { fallbackFrom: 'ctx-b', fallbackReason: 'busy' }),
		],
	})
	expect(locations.cloud).toMatchObject({
		fallbackRuns: 3,
		fallbackSources: 2,
		fallbackFromName: null,
		fallbackReason: null,
	})
	expect(
		locations.contexts.map((row) => [row.name, row.fellBackToCloud]),
	).toEqual([
		['alpha', 2],
		['bravo', 1],
	])
})

test('no registered contexts and no runs yields empty rows', () => {
	const locations = buildRunLocations({ contexts: [], counts: [] })
	expect(locations).toMatchObject({
		hasContexts: false,
		contexts: [],
		totalRuns: 0,
		maxRuns: 0,
	})
})

test('top five contexts show before the expander', () => {
	const rows = buildRunLocations({
		contexts: Array.from({ length: 12 }, (_, i) => ({
			id: `ctx-${i}`,
			name: `machine-${i}`,
			offline: false,
		})),
		counts: Array.from({ length: 12 }, (_, i) =>
			count(`context:ctx-${i}`, i + 1),
		),
	}).contexts
	expect(splitRunLocationContexts(rows, false)).toMatchObject({ hidden: 7 })
	expect(splitRunLocationContexts(rows, false).visible).toHaveLength(5)
	expect(splitRunLocationContexts(rows, true).visible).toHaveLength(12)
	expect(splitRunLocationContexts(rows.slice(0, 5), false)).toMatchObject({
		hidden: 0,
	})
})

test('the danger threshold starts at exactly 10%', () => {
	expect(runLocationsDangerErrorRate).toBe(0.1)
	expect(runLocationErrorRate({ runs: 10, errors: 1 })).toBe(0.1)
	expect(runLocationErrorRate({ runs: 0, errors: 0 })).toBe(0)
})

test('fallback reasons without their own wording read as unavailable', () => {
	const locations = buildRunLocations({
		contexts: [{ id: 'ctx-a', name: 'alpha', offline: false }],
		counts: [
			count('cloud', 2, { fallbackFrom: 'ctx-a', fallbackReason: 'timeout' }),
		],
	})
	expect(locations.contexts[0]).toMatchObject({
		fellBackToCloud: 2,
		fallbackReason: 'unavailable',
	})
	expect(locations.cloud.fallbackReason).toBe('unavailable')
})

test('mixed fallback reasons from one context read as unavailable', () => {
	const locations = buildRunLocations({
		contexts: [{ id: 'ctx-a', name: 'alpha', offline: false }],
		counts: [
			count('cloud', 3, { fallbackFrom: 'ctx-a', fallbackReason: 'offline' }),
			count('cloud', 1, { fallbackFrom: 'ctx-a', fallbackReason: 'busy' }),
			count('cloud', 2, {
				fallbackFrom: 'ctx-a',
				fallbackReason: 'offline',
				status: 'error',
			}),
		],
	})
	expect(locations.contexts[0]).toMatchObject({
		fellBackToCloud: 6,
		fallbackReason: 'unavailable',
	})
	expect(locations.cloud).toMatchObject({
		fallbackRuns: 6,
		fallbackFromName: 'alpha',
		fallbackReason: 'unavailable',
	})
})

test('one shared fallback reason keeps its own wording', () => {
	const locations = buildRunLocations({
		contexts: [{ id: 'ctx-a', name: 'alpha', offline: false }],
		counts: [
			count('cloud', 1, { fallbackFrom: 'ctx-a', fallbackReason: 'rejected' }),
			count('cloud', 1, { fallbackFrom: 'ctx-a', fallbackReason: 'paused' }),
		],
	})
	expect(locations.contexts[0]?.fallbackReason).toBe('declined')
	expect(locations.cloud.fallbackReason).toBe('declined')
})

test('retired contexts keep their fallbacks regardless of row order', () => {
	const locations = buildRunLocations({
		contexts: [],
		counts: [
			count('cloud', 3, { fallbackFrom: 'ctx-gone', fallbackReason: 'busy' }),
			count('context:ctx-gone', 1, { name: 'retired' }),
		],
	})
	expect(locations.contexts[0]).toMatchObject({
		name: 'retired',
		runs: 1,
		fellBackToCloud: 3,
		fallbackReason: 'busy',
	})
	expect(locations.cloud.fallbackFromName).toBe('retired')
})

test('an unreadable context list is not treated as no contexts', () => {
	const locations = buildRunLocations({
		contexts: null,
		counts: [count('cloud', 2)],
	})
	expect(locations).toMatchObject({
		hasContexts: false,
		contextsUnavailable: true,
	})
})
