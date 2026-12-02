import { expect, test } from 'vitest'
import {
	buildD1ReplicaReadDataPoint,
	buildD1ReplicaReadRetrySiteQuery,
	buildD1ReplicaReadTotalsQuery,
	d1ReplicaRetryCallSite,
	d1ReplicaRetryCause,
	parseD1ReplicaReadColos,
	parseD1ReplicaReadTotals,
	parseD1ReplicaRetrySites,
	resolveD1ReplicaReadEventsDataset,
} from '#worker/d1-replica-read-events.ts'

test('a point carries outcome classes and the colo only', () => {
	expect(
		buildD1ReplicaReadDataPoint({
			retry: 'read_failed',
			status: 500,
			documentFailed: true,
			colo: 'LHR',
		}),
	).toEqual({
		blobs: ['read_failed', '5xx', 'error', 'LHR', '', ''],
		doubles: [1],
	})
	expect(
		buildD1ReplicaReadDataPoint({ status: 200, documentFailed: false }),
	).toEqual({ blobs: ['none', 'ok', 'ok', '', '', ''], doubles: [1] })
	expect(
		buildD1ReplicaReadDataPoint({
			retry: 'write',
			status: 200,
			documentFailed: false,
			callSite: 'GET /@:owner/-/billing',
			cause: 'UPDATE orgs',
		}).blobs,
	).toEqual(['write', 'ok', 'ok', '', 'GET /@:owner/-/billing', 'UPDATE orgs'])
})

test('a retry names its call site without owner or package names', () => {
	expect(
		d1ReplicaRetryCallSite(
			'GET',
			'/_serverFn/b45a311a9b99f446fa1e06cf0234b7d3356e4dd2cd4d3f164080872bd87f611b',
		),
	).toBe('GET /_serverFn/b45a311a9b99')
	expect(d1ReplicaRetryCallSite('GET', '/@jelias/-/billing')).toBe(
		'GET /@:owner/-/billing',
	)
	expect(
		d1ReplicaRetryCallSite('GET', '/@kody/kody-factory/tree/main/src/a.ts'),
	).toBe('GET /@:owner/:package/tree')
	expect(d1ReplicaRetryCallSite('GET', '/@jane')).toBe('GET /@:owner')
	expect(d1ReplicaRetryCallSite('POST', '/mcp')).toBe('POST /mcp')
	expect(d1ReplicaRetryCallSite('GET', '/')).toBe('GET /')
})

test('a retry cause keeps the verb and table or the error, not SQL values', () => {
	expect(
		d1ReplicaRetryCause(
			'write',
			'UPDATE orgs SET stripe_plan = ?, stripe_price_id = ?, stripe_credits_eligible = ',
		),
	).toBe('UPDATE orgs')
	expect(
		d1ReplicaRetryCause(
			'write',
			'INSERT OR IGNORE INTO credit_wallets (user_id, created_at, updated_at)',
		),
	).toBe('INSERT OR IGNORE INTO credit_wallets')
	expect(
		d1ReplicaRetryCause(
			'write',
			'CREATE TABLE IF NOT EXISTS _rate_limits (\n\t\t\t\tid INTEGER',
		),
	).toBe('CREATE TABLE IF NOT EXISTS _rate_limits')
	expect(d1ReplicaRetryCause('write', 'exec')).toBe('write')
	expect(
		d1ReplicaRetryCause(
			'read_failed',
			'Error: D1_ERROR: Network connection lost',
		),
	).toBe('Network connection lost')
	expect(
		d1ReplicaRetryCause(
			'read_failed',
			'Error: D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
		),
	).toBe('D1 DB is overloaded')
	expect(
		d1ReplicaRetryCause(
			'read_failed',
			'Error: D1_ERROR: internal error; reference = ogvp3iai3qumk4fhf7401p38',
		),
	).toBe('internal error')
})

test('the retry site query groups retries by reason, call site, and cause', () => {
	const query = buildD1ReplicaReadRetrySiteQuery({
		dataset: 'kody_d1_replica_read_events',
		windowStart: new Date('2026-11-24T23:45:00Z'),
		windowEnd: new Date('2026-11-25T00:00:00Z'),
	})
	expect(query).toContain("AND blob1 != 'none'")
	expect(query).toContain('GROUP BY reason, call_site, cause')
	expect(
		parseD1ReplicaRetrySites([
			{
				reason: 'write',
				call_site: 'GET /mcp',
				cause: 'UPDATE orgs',
				retries: '3',
			},
			{ reason: 'none', call_site: '', cause: '', retries: 9 },
		]),
	).toEqual([
		{ reason: 'write', callSite: 'GET /mcp', cause: 'UPDATE orgs', retries: 3 },
	])
})

test('the totals query counts sampled points over a bounded window', () => {
	const query = buildD1ReplicaReadTotalsQuery({
		dataset: resolveD1ReplicaReadEventsDataset({}),
		windowStart: new Date('2026-11-24T23:45:00Z'),
		windowEnd: new Date('2026-11-25T00:00:00Z'),
	})
	expect(query).toContain('FROM kody_d1_replica_read_events\n')
	expect(query).toContain('SUM(_sample_interval) AS replica_reads')
	expect(query).toContain("timestamp >= toDateTime('2026-11-24 23:45:00')")
	expect(query).toContain("timestamp < toDateTime('2026-11-25 00:00:00')")
	expect(
		resolveD1ReplicaReadEventsDataset({ SENTRY_ENVIRONMENT: 'preview' }),
	).toBe('kody_d1_replica_read_events_preview')
})

test('parsing tolerates strings, nulls, and empty results', () => {
	expect(
		parseD1ReplicaReadTotals([
			{ replica_reads: '1200', retries: 30, read_failures: null },
		]),
	).toEqual({
		replicaReads: 1200,
		retries: 30,
		writeRetries: 0,
		readFailures: 0,
		failedResponses: 0,
		document500s: 0,
	})
	expect(parseD1ReplicaReadTotals([]).replicaReads).toBe(0)
	expect(
		parseD1ReplicaReadColos([
			{ colo: 'DFW', retries: '4', failed_responses: 1 },
			{ colo: '', retries: 2, failed_responses: 0 },
		]),
	).toEqual([{ colo: 'DFW', retries: 4, failedResponses: 1 }])
})
