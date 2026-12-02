import { expect, test } from 'vitest'
import {
	buildActivitySearch,
	readAccountActivityFilters,
	statusFilterToRunStatus,
	surfaceFilterToRunSurface,
} from './account-activity-filters.ts'

type Search = Parameters<typeof buildActivitySearch>[0]

const errorsDefault: Search = {
	view: 'errors',
	status: 'error',
	surface: 'all',
	triage: 'open',
}
const recentDefault: Search = {
	view: 'recent',
	status: 'all',
	surface: 'all',
	triage: 'all',
}

test('activity URL defaults stay on open errors and recent runs flip to all history', () => {
	const filters = (
		viewFilter: string,
		statusFilter: string,
		surfaceFilter: string,
		triageFilter: string,
		cursor: string | null = null,
		ranOnFilter = 'all',
	) => ({
		viewFilter,
		statusFilter,
		surfaceFilter,
		triageFilter,
		ranOnFilter,
		cursor,
	})
	const reads: Array<[search: string, ReturnType<typeof filters>]> = [
		['', filters('errors', 'error', 'all', 'open')],
		[
			'?status=all&surface=job&cursor=abc&error_triage=ignored',
			filters('errors', 'all', 'job', 'ignored', 'abc'),
		],
		['?view=recent', filters('recent', 'all', 'all', 'all')],
		[
			'?view=recent&status=success&surface=webhook',
			filters('recent', 'success', 'webhook', 'all'),
		],
		['?view=nope&status=success', filters('errors', 'success', 'all', 'open')],
		[
			'?view=recent&ranOn=cloud',
			filters('recent', 'all', 'all', 'all', null, 'cloud'),
		],
		[
			'?view=recent&ranOn=local',
			filters('recent', 'all', 'all', 'all', null, 'local'),
		],
		[
			'?view=recent&ranOn=ctx-123',
			filters('recent', 'all', 'all', 'all', null, 'ctx-123'),
		],
		[
			'?view=recent&ranOn=bad%20value',
			filters('recent', 'all', 'all', 'all', null, 'all'),
		],
	]
	expect(
		reads.map(([search]) => [
			search,
			readAccountActivityFilters(
				`https://example.com/account/activity${search}`,
			),
		]),
	).toEqual(reads)

	expect(
		(['error', 'success', 'running', 'all'] as const).map(
			statusFilterToRunStatus,
		),
	).toEqual(['error', 'success', 'running', null])
	expect((['all', 'webhook'] as const).map(surfaceFilterToRunSurface)).toEqual([
		null,
		'webhook',
	])

	const searches: Array<Search> = [
		errorsDefault,
		recentDefault,
		{ view: 'recent', status: 'success', surface: 'job', triage: 'open' },
		{ ...recentDefault, ranOn: 'cloud' },
		{ ...recentDefault, ranOn: 'local' },
		{ ...recentDefault, ranOn: 'all' },
	]
	expect(searches.map(buildActivitySearch)).toEqual([
		'',
		'?view=recent',
		'?view=recent&status=success&surface=job&error_triage=open',
		'?view=recent&ranOn=cloud',
		'?view=recent&ranOn=local',
		'?view=recent',
	])
})
