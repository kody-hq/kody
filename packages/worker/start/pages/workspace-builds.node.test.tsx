import { expect, test, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
	buildLines,
	buildRefLabel,
	checkResults,
	compareStages,
	diagnosticLocation,
	logText,
	searchLog,
	historySummary,
	durationScale,
	pipeline,
	type BuildDetail,
} from './build-pipeline.ts'
import { buildsHref, buildFilters, buildView } from '#universal/builds.ts'
import { renderHighlightedCode } from '../components/syntax-highlight.tsx'
import { plainHighlightedCode } from '#universal/highlighted-code.ts'
import { artifactLabel } from './build-artifacts.tsx'
import {
	applyBuildFrame,
	buildUpdates,
	mergeBuildUpdate,
} from './build-stream.ts'
import { buildDetailQuery } from '../builds-query.ts'
import { BuildReport } from './workspace-builds.tsx'
import type { ComponentProps } from 'react'

vi.mock(import('@tanstack/react-router'), async (load) => ({
	...(await load()),
	useNavigate: () => vi.fn(),
}))
vi.mock('#start/server/builds', () => ({
	listBuilds: vi.fn(),
	readBuild: vi.fn(),
}))
vi.mock('../components/site-link.tsx', () => ({
	SiteLink: ({
		resetScroll,
		preload,
		children,
		...props
	}: ComponentProps<'a'> & { resetScroll?: boolean; preload?: boolean }) => (
		<a {...props}>{children}</a>
	),
}))
const timestamp = (second: number) =>
	new Date(Date.UTC(2026, 11, 30, 12, 0, second)).toISOString()
const detail: BuildDetail = {
	run: {
		id: 'dynwf-123',
		repo: 'shop',
		packageId: 'p',
		commit: 'abcdef1234567890',
		kind: 'Publish',
		created: timestamp(0),
		ended: timestamp(20),
		status: 'failed',
		state: 'failed',
		active: false,
		error: 'Checks failed',
		retry: null,
		progress: null,
	},
	asOf: Date.parse(timestamp(20)),
	previous: null,
	canCancel: true,
	canViewWorkflow: true,
	canReview: false,
	canInspectArtifacts: false,
	canCheck: true,
	attempts: [],
	events: [
		{
			seq: 1,
			at: timestamp(1),
			phase: 'prepare',
			message: 'Reading the uploaded tree.',
		},
		{
			seq: 2,
			at: timestamp(3),
			phase: 'checks',
			message: 'Running publish checks.',
		},
		{
			seq: 3,
			at: timestamp(12),
			phase: 'artifact_build',
			message: 'Built 1 of 2 chunks.',
		},
		{
			seq: 4,
			at: timestamp(15),
			phase: 'artifact_build',
			message: 'Built 2 of 2 chunks.',
		},
	],
	result: {
		status: 'checks_failed',
		failed_checks: [
			{ kind: 'bundle', ok: false, message: 'Missing export in src/index.ts' },
		],
		phase_timings: { checks_ms: 9000, rebuild_ms: 8000 },
	},
}

test('stage timing groups consecutive chunks and separates retries', () => {
	const retried = {
		...detail,
		events: [
			...detail.events,
			{ seq: 5, phase: 'checks', at: timestamp(17), message: 'Retry' },
		],
	}
	expect(pipeline(retried, 0).map((stage) => [stage.key, stage.width])).toEqual(
		[
			['start', 5],
			['s1', 10],
			['s2', 45],
			['s3', 25],
			['s5', 15],
		],
	)
	const lines = buildLines(retried)
	expect(lines.filter((line) => line.stage === 's3')).toHaveLength(2)
	expect(
		lines.filter((line) => line.stage === 's5').map((line) => line.text),
	).toContain('Retry')
	expect(logText(buildLines(detail))).toContain('FAIL  bundle')
	expect(buildsHref('team', { repo: 'shop', stage: 's3' }, 'a&b')).toBe(
		'/@team/-/repositories/builds/a%26b?repo=shop&stage=s3',
	)
})

test('run detail shows failed checks, commit, stage links and logs', () => {
	const html = renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<BuildReport detail={detail} view={{}} orgSlug="team" />
		</QueryClientProvider>,
	)
	expect(html).toContain('Missing export in src/index.ts')
	expect(html).toContain('stage=s3')
	expect(html).toContain('/@team/shop/tree/abcdef1234567890')
	expect(html).toContain('Download log')
	expect(html).toContain('Rerun checks')
	expect(html).toContain('/@team/-/workflows/dynwf-123')
	expect(report({ ...detail, canViewWorkflow: false })).not.toContain(
		'/-/workflows/',
	)
})

test('a live report follows incoming progress and never offers a concurrent rerun', () => {
	const active: BuildDetail = {
		...detail,
		run: {
			...detail.run,
			status: 'running',
			state: 'active',
			active: true,
			ended: null,
			error: null,
		},
		result: null,
	}
	const html = renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<BuildReport detail={active} orgSlug="team" view={{ stage: 's3' }} />
		</QueryClientProvider>,
	)
	expect(html).toContain('Live log')
	expect(html).toContain('Pause scrolling')
	expect(html).toContain('Built 2 of 2 chunks.')
	expect(html).not.toContain('Reading the uploaded tree.')
	expect(html).not.toContain('Rerun checks')
})

test('overlapping phases use their own finish times and log lines keep stable numbers', () => {
	const parallel: BuildDetail = {
		...detail,
		events: [
			{
				seq: 10,
				at: timestamp(1),
				phase: 'checks',
				message: 'Checking repository.',
			},
			{
				seq: 11,
				at: timestamp(3),
				phase: 'checks_typecheck_started',
				message: 'Typecheck started.',
			},
			{
				seq: 12,
				at: timestamp(4),
				phase: 'checks_bundle_started',
				message: 'Bundle started.',
			},
			{
				seq: 13,
				at: timestamp(9),
				phase: 'checks_bundle_failed',
				message: 'Missing export.',
			},
			{
				seq: 14,
				at: timestamp(16),
				phase: 'checks_typecheck_passed',
				message: 'Typecheck finished.',
			},
			{
				seq: 15,
				at: timestamp(18),
				phase: 'checks_failed',
				message: '1 check failed.',
			},
		],
	}
	const stages = pipeline(parallel, 0)
	expect(stages.map((stage) => [stage.phase, stage.ms, stage.state])).toEqual([
		['startup', 1000, 'finished'],
		['checks', 2000, 'passed'],
		['checks_typecheck', 13000, 'passed'],
		['checks_bundle', 5000, 'failed'],
	])
	const lines = buildLines(parallel)
	expect(lines.slice(1, 7).map((line) => line.text)).toEqual(
		parallel.events.map((e) => e.message),
	)
	expect(lines.filter((l) => l.stage === 's11').map((l) => l.number)).toEqual([
		3, 6,
	])
	expect(
		searchLog(lines, 'MISSING EXPORT').map((i) => lines[i]?.number),
	).toEqual([5, 8])
	expect(lines.find((l) => l.checkIndex === 0)).toMatchObject({
		stage: 's12',
		level: 'error',
	})
})

test('cancelling parallel checks leaves only the completed ones marked as passed', () => {
	const stages = pipeline(
		{
			...detail,
			run: { ...detail.run, status: 'terminated', state: 'cancelled' },
			result: null,
			events: [
				'checks_imports_started',
				'checks_typecheck_started',
				'checks_bundle_started',
				'checks_imports_passed',
			].map((phase, i) => ({
				phase,
				at: timestamp(i + 1),
				seq: i + 1,
				message: phase,
			})),
		},
		0,
	)
	expect(
		stages.filter((stage) => stage.task).map((stage) => stage.state),
	).toEqual(['passed', 'cancelled', 'cancelled'])
})

test('line links preserve the exact repository filter and search text through the history round trip', () => {
	const filters = {
		q: '001e3%&',
		repo: 'true',
		state: 'failed',
		kind: 'Check',
		period: '7d',
		before: 'o+3/X==',
	} as const
	const url = new URL(
		buildsHref('team', { ...filters, stage: 's21', line: 13 }, 'run'),
		'https://example.test',
	)
	expect(buildFilters(url.search)).toEqual(filters)
	expect(url.searchParams.get('line')).toBe('13')
	expect(buildsHref('team', buildFilters(url.search))).not.toContain('stage=')
	expect(buildFilters('?kind=raw&state=broken&period=never&q=  ')).toEqual({})
})

test('history excludes holds, cancellations and unknown legacy outcomes from the pass rate and median', () => {
	const run = detail.run
	const outcomes = historySummary([
		run,
		{ ...run, state: 'passed', ended: timestamp(30) },
		{ ...run, state: 'approval' },
		{ ...run, state: 'cancelled' },
		{ ...run, state: 'finished' },
	])
	expect(outcomes).toEqual({ decided: 2, passed: 1, median: 25000 })
})
test('expired evidence, multiline failures and redacted attempts have predictable log output', () => {
	const lines = buildLines({
		...detail,
		result: null,
		events: [],
		run: { ...detail.run, error: 'first\nsecond' },
		attempts: [
			{
				id: 'try',
				duration: 4,
				user: null,
				started: timestamp(2),
				error: 'first\nsecond',
				status: 'error',
				logs: [{ message: 'one\ntwo', level: 'warn' }],
			},
		],
	})
	expect(lines.map((l) => l.text)).toEqual([
		'first',
		'second',
		'error',
		'one',
		'two',
	])
	expect(lines.map((l) => l.level)).toEqual([
		'error',
		'error',
		'error',
		'warn',
		'warn',
	])
})
test('server markup stays bounded while the whole log remains searchable', () => {
	const many: BuildDetail = {
		...detail,
		events: Array.from({ length: 2000 }, (_, i) => ({
			seq: i + 1,
			at: timestamp(1),
			phase: 'checks',
			message: 'Log record ' + i,
		})),
	}
	const html = renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<BuildReport detail={many} view={{}} orgSlug="team" />
		</QueryClientProvider>,
	)
	expect(html).toContain('Log record 0')
	expect(html).not.toContain('Log record 1980')
	expect(searchLog(buildLines(many), 'Log record 1980')).toEqual([1981])
})

function report(
	data: BuildDetail,
	view: Parameters<typeof BuildReport>[0]['view'] = {},
) {
	return renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<BuildReport detail={data} orgSlug="team" view={view} />
		</QueryClientProvider>,
	)
}

test('failed attempts close at retry, backoff is visible and shared lines do not shift with log permissions', () => {
	const attempt = {
		id: 'a1',
		started: timestamp(1),
		duration: 6900,
		user: 'bob',
		status: 'error',
		error: 'Builder disconnected',
		logs: [{ level: 'error', message: 'Timed out' }],
	}
	const waiting: BuildDetail = {
		...detail,
		result: null,
		canCheck: false,
		attempts: [attempt],
		run: {
			...detail.run,
			status: 'running',
			state: 'active',
			active: true,
			error: null,
			ended: null,
			progress: { phase: 'retry', message: 'Waiting to retry.' },
		},
		events: [
			{
				seq: 1,
				phase: 'publish_prepare',
				at: timestamp(1),
				message: 'Starting the publish worker.',
			},
			{ seq: 2, phase: 'head', at: timestamp(3), message: 'Reading HEAD.' },
			{
				seq: 3,
				phase: 'retry',
				at: timestamp(8),
				message: 'Waiting to retry.',
			},
		],
	}
	expect(
		pipeline(waiting, Date.parse(timestamp(12)))
			.slice(-2)
			.map((s) => [s.phase, s.ms, s.state]),
	).toEqual([
		['head', 5000, 'failed'],
		['retry', 4000, 'active'],
	])
	expect(report(waiting)).toContain('Retrying')
	expect(report(waiting)).toContain('Builder disconnected')
	expect(report({ ...waiting, attempts: [] })).not.toContain(
		'Builder disconnected',
	)
	const completed: BuildDetail = {
		...detail,
		attempts: [attempt],
		events: [
			...waiting.events,
			{
				seq: 4,
				phase: 'publish_prepare',
				at: timestamp(12),
				message: 'Retrying.',
			},
			{ seq: 5, phase: 'head', at: timestamp(15), message: 'Reading HEAD.' },
		],
	}
	const stages = pipeline(completed, 0)
	expect(stages[3]).toMatchObject({
		phase: 'retry',
		state: 'finished',
		ms: 4000,
	})
	const baseline = pipeline(
		{ ...detail, events: completed.events.slice(-2) },
		0,
	)
	const comparison = compareStages(stages, baseline)
	expect([...comparison.pairs.keys()]).toEqual(['s5', 's4', 'start'])
	const live = buildLines(waiting)
	const reader = buildLines({ ...completed, attempts: [] })
	const full = buildLines(completed)
	expect(full.slice(0, live.length)).toEqual(live)
	expect(full.slice(0, reader.length)).toEqual(reader)
	expect(full.at(-1)?.text).toBe('Builder disconnected')
})

test('log focus keeps context and stage links while hiding the pipeline', () => {
	const html = report(detail, {
		stage: 's3',
		log: true,
		line: 5,
		compare: true,
	})
	expect(html).not.toContain('Pipeline stages')
	expect(html).toContain('Show pipeline')
	expect(html).toContain('Built 2 of 2 chunks.')
	expect(html).not.toContain('Reading the uploaded tree.')
	expect(html).toContain('Copy link to line 5')
	expect(html).toContain('log=1&amp;compare=1&amp;stage=s3&amp;line=5')
})

test('approvals point to the held commit, dependent snapshots and artifact state are honest', () => {
	const approval: BuildDetail = {
		...detail,
		canReview: true,
		run: { ...detail.run, commit: null, state: 'approval', error: null },
		result: {
			held_commit: 'held1',
			serving_commit: 'live2',
			artifacts_rebuilt: false,
			status: 'held_for_approval',
			static_dependents: {
				total: 2,
				stale: 1,
				truncated: true,
				items: [
					{
						name: '@team/dashboard',
						kody_id: 'dashboard',
						stale: true,
						artifact_count: 1,
						entrypoints: ['index.ts'],
						entrypoints_truncated: false,
					},
				],
			},
		},
	}
	const html = report(approval)
	expect(html).toContain('commit=held1')
	expect(html).toContain('Artifacts reused')
	expect(html).toContain('2 dependent packages · 1 out of date')
	expect(html).toContain('Republish to update')
	expect(html).toContain('builds?repo=dashboard')
})

test('a long retry does not flatten typical timings and the duration axis can return to linear', () => {
	const skew = [110, 200, 305, 340, 210000]
	const axis = durationScale(skew)
	expect(axis.logarithmic).toBe(true)
	expect(axis.height(0)).toBe(0)
	expect(axis.height(110)).toBeGreaterThan(30)
	expect(axis.height(axis.middle)).toBeCloseTo(50)
	expect(axis.height(210000)).toBeCloseTo(100)
	expect(durationScale(skew, false).middle).toBe(105000)
	expect(durationScale([0, 0, 0]).height(0)).toBe(0)
	expect(durationScale([1200, 800, 900, 750]).logarithmic).toBe(false)
})

test('log ranges preserve the anchor in both directions and drop invalid line numbers', () => {
	const view = buildView('?log=1&line=5-3')
	expect(view).toMatchObject({ line: 5, endLine: 3, log: true })
	expect(buildsHref('team', view, 'id')).toContain('?log=1&line=5-3')
	expect(report(detail, view)).toContain('Copy link to lines 3 to 5')
	expect(report(detail, view)).toContain('Copy lines')
	expect(report(detail, { line: 3, endLine: 120 })).toContain(
		'Line 120 is unavailable.',
	)
	for (const line of [
		'0',
		'-12',
		'3-0',
		'5.1',
		'7e1',
		'2-3-4',
		'9007199254740993',
	])
		expect(buildView('?line=' + line).line).toBeUndefined()
})

test('skipped and deferred checks are not counted as passes', () => {
	const checks = [
		{
			kind: 'typecheck',
			ok: true,
			message: 'No package runtime entrypoint(s) to typecheck.',
		},
		{
			kind: 'bundle',
			ok: true,
			message:
				'No runtime artifacts to build: the package has no entry points.',
		},
	]
	const html = report({ ...detail, result: { checks } })
	expect(html).toContain('2 skipped')
	expect(html).not.toContain('0 of 0')
	const failed = report({
		...detail,
		result: {
			checks: [
				...checks,
				{ kind: 'lint', ok: false, message: 'Invalid import' },
			],
		},
	})
	expect(failed).toContain('1 failed check · 2 skipped')
	expect(failed).not.toContain('0 of 1')
	expect(html).toContain('SKIP  bundle')
})

test('artifact labels distinguish modules with the same entry file', () => {
	expect(artifactLabel('importable-module', '.')).toBe(
		'Importable module · Root export',
	)
	expect(artifactLabel('module', './client')).toBe('Module · ./client')
	expect(artifactLabel('app', null)).toBe('App')
})

test('branch names keep their slash and tags are distinguishable from branches', () => {
	expect(buildRefLabel('refs/heads/feature/cart')).toBe('feature/cart')
	expect(buildRefLabel('refs/tags/feature/cart')).toBe('Tag feature/cart')
})

test('compiler positions link only to safe paths in the exact saved commit', () => {
	const message = 'src/checkout.ts:37:5 Type mismatch.'
	const html = report({
		...detail,
		result: { checks: [{ kind: 'typecheck', ok: false, message }] },
	})
	expect(html).toContain(
		'/@team/shop/tree/abcdef1234567890/src/checkout.ts#L37',
	)
	expect(
		diagnosticLocation({ ...detail.run, commit: null }, message),
	).toBeNull()
	for (const path of [
		'/home/me/file.ts',
		'src/../other.ts',
		'...//external.ts',
		'https://outside.example/file.ts',
		'%2e%2e/secret.ts',
		'foo.ts#L10',
		'file.ts?x',
		'C:\\src\\app.ts',
	]) {
		expect(diagnosticLocation(detail.run, path + ':10:3 oops')).toBeNull()
	}
	expect(
		diagnosticLocation(detail.run, './src/routes/$id.tsx:9:1: error'),
	).toMatchObject({ path: 'src/routes/$id.tsx', line: 9 })
})

test('source links highlight the requested line without changing the text or expanding every plain line', () => {
	const plain = plainHighlightedCode('first\nsecond\nthird', 'typescript')
	for (const code of [
		plain,
		{
			...plain,
			plain: false,
			lines: plain.code.split('\n').map((content) => [{ content }]),
		},
	]) {
		const html = renderToStaticMarkup(renderHighlightedCode(code, undefined, 2))
		expect(html).toContain('id="L2"')
		expect(html.match(/data-source-line/g)).toHaveLength(1)
		expect(html.replace(/<[^>]*>/g, '')).toBe(plain.code)
		expect(
			renderToStaticMarkup(renderHighlightedCode(code, undefined, 300)),
		).not.toContain('data-source-line')
	}
})

test('older retained builds distinguish expired results from recent read errors', () => {
	const older = {
		...detail,
		asOf: detail.asOf + 86_400_000,
		result: null,
		run: { ...detail.run, state: 'finished' as const },
	}
	expect(report(older)).toContain('Detailed results expire after one day.')
	expect(report({ ...older, resultUnavailable: true })).not.toContain(
		'Detailed results expire',
	)
	expect(report({ ...older, asOf: detail.asOf })).not.toContain(
		'Detailed results expire',
	)
})

test('stream replay accepts a split UTF-8 line, rejects a truncated event and closes on unsubscribe', async () => {
	const lines = [
		{
			type: 'detail',
			after: 0,
			data: { ...detail, run: { ...detail.run, repo: 'café' } },
		},
		{ type: 'detail', after: 4, data: detail },
	]
	const encoder = new TextEncoder()
	const data = encoder.encode(
		lines.map((line) => JSON.stringify(line) + '\n').join(''),
	)
	const split = data.indexOf(0xc3) + 1
	const response = (
		body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>,
	) =>
		new Response(body, {
			headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
		})
	let cancelled = false
	const stream = new ReadableStream<Uint8Array>({
		start(c) {
			c.enqueue(data.slice(0, split))
			c.enqueue(data.slice(split))
		},
		cancel() {
			cancelled = true
		},
	})
	const frames = buildUpdates(response(stream))
	expect((await frames.next()).value).toEqual(lines[0])
	expect((await frames.next()).value).toEqual(lines[1])
	await frames.return(undefined)
	expect(cancelled).toBe(true)
	const truncated = buildUpdates(response(data.slice(0, split)))
	await expect(truncated.next()).rejects.toThrow('incomplete')
	await expect(
		buildUpdates(new Response('not a stream')).next(),
	).rejects.toThrow('open the build stream')
})

test('a reconnect deduplicates overlap, keeps out-of-order lines, and drops private logs on a permission reset', () => {
	const live = {
		...detail,
		run: { ...detail.run, ended: null, active: true },
		events: detail.events.slice(0, 2),
	}
	const output: BuildDetail['events'][number] = {
		seq: 6,
		phase: 'output',
		at: timestamp(13),
		message: '',
		outputLines: 1,
		output: [
			{
				source: 'executor',
				attemptId: 'attempt-1',
				level: 'log',
				message: 'private',
			},
		],
	}
	const batch = {
		...live,
		asOf: live.asOf - 1,
		events: [detail.events[1]!, output],
	}
	const next = mergeBuildUpdate(
		live,
		{
			type: 'detail',
			after: 1,
			data: batch,
		},
		true,
	)!
	expect(next.events.map((e) => e.seq)).toEqual([1, 2, 6])
	expect(next.asOf).toBe(live.asOf)
	expect(
		mergeBuildUpdate(next, { type: 'detail', after: 1, data: batch }, true),
	).toEqual(next)
	const restricted = { ...live, canViewWorkflow: false }
	expect(
		mergeBuildUpdate(next, { type: 'detail', data: restricted }, true),
	).toBe(restricted)
	expect(
		mergeBuildUpdate(
			restricted,
			{ type: 'detail', after: 1, data: batch },
			true,
		),
	).toBe(restricted)
	expect(
		mergeBuildUpdate(detail, { type: 'detail', after: 1, data: batch }, true),
	).toBe(detail)
})

test('a revoked subscription cannot restore a full private frame, including a terminal replay', () => {
	const client = new QueryClient()
	const { queryKey } = buildDetailQuery('alice', {
		orgSlug: 'team',
		id: detail.run.id,
	})
	const restricted = {
		...detail,
		run: { ...detail.run, active: true },
		canViewWorkflow: false,
		events: [],
		attempts: [],
	}
	client.setQueryData(queryKey, restricted)
	const frame = {
		type: 'detail',
		data: { ...detail, outputRevision: 1 },
	} as const
	expect(applyBuildFrame(client, queryKey, true, frame)).toBe(false)
	expect(client.getQueryData(queryKey)).toBe(restricted)
	// A new request opened from the restricted snapshot may restore a grant.
	expect(applyBuildFrame(client, queryKey, false, frame)).toBe(true)
	expect(client.getQueryData(queryKey)).toEqual(frame.data)
	expect(
		applyBuildFrame(client, queryKey, false, {
			type: 'detail',
			data: restricted,
		}),
	).toBe(false)
	expect(client.getQueryData(queryKey)).toEqual(frame.data)
	client.clear()
})

test.each(['mask', 'revoke'])(
	'a late detail refetch cannot undo a stream %s',
	async (change) => {
		const client = new QueryClient()
		const page = buildDetailQuery('alice', {
			orgSlug: 'team',
			id: detail.run.id,
		})
		const live = { ...detail, run: { ...detail.run, active: true } }
		client.setQueryData(page.queryKey, live)
		let release!: (data: BuildDetail) => void
		const request = new Promise<BuildDetail>((resolve) => {
			release = resolve
		})
		let signal!: AbortSignal
		const refetch = client.fetchQuery({
			...page,
			staleTime: 0,
			queryFn: (ctx) => {
				signal = ctx.signal
				return request
			},
		})
		const reset = {
			...live,
			events: [],
			attempts: [],
			...(change === 'mask'
				? { outputRevision: 1 }
				: { canViewWorkflow: false }),
		}
		expect(
			applyBuildFrame(client, page.queryKey, true, {
				type: 'detail',
				data: reset,
			}),
		).toBe(true)
		expect(signal.aborted).toBe(true)
		release(live)
		await refetch
		expect(client.getQueryData(page.queryKey)).toEqual(reset)
		expect(
			applyBuildFrame(client, page.queryKey, true, {
				type: 'detail',
				data: live,
			}),
		).toBe(false)
		expect(client.getQueryData(page.queryKey)).toEqual(reset)
		// No delta can relabel the pre-mask transcript with a newer revision.
		expect(
			mergeBuildUpdate(live, { type: 'detail', after: 1, data: reset }, true),
		).toBe(live)
		client.clear()
	},
)

test('live output stays in arrival order and matches terminal logs by attempt and occurrence', () => {
	const duplicate = {
		source: 'executor' as const,
		attemptId: 'first',
		level: 'warn' as const,
		message: 'retry\nsoon',
	}
	const streamed: BuildDetail = {
		...detail,
		result: null,
		run: {
			...detail.run,
			error: null,
			active: true,
			ended: null,
			status: 'running',
			state: 'active',
		},
		events: [
			detail.events[0]!,
			{
				at: timestamp(2),
				seq: 2,
				phase: 'output',
				message: '',
				outputLines: 5,
				output: [
					duplicate,
					duplicate,
					{
						source: 'check',
						level: 'info',
						message: 'Valid manifest',
						check: { kind: 'manifest', ok: true },
					},
				],
			},
			{ ...detail.events[1]!, seq: 3 },
		],
	}
	const lines = buildLines(streamed)
	expect(lines.map((l) => l.text)).toEqual([
		'Build requested.',
		'Reading the uploaded tree.',
		'retry',
		'soon',
		'retry',
		'soon',
		'Valid manifest',
		'Running publish checks.',
	])
	expect(lines.filter((l) => l.executor)).toHaveLength(5)
	expect(lines.at(-1)?.number).toBe(8)
	expect(checkResults(streamed)).toEqual([
		{ kind: 'manifest', ok: true, message: 'Valid manifest' },
	])
	const viewer = buildLines({
		...streamed,
		canViewWorkflow: false,
		events: streamed.events.map(({ output: _output, ...event }) => event),
	})
	expect(viewer.map((l) => l.number)).toEqual([1, 2, 8])
	const retained = { message: duplicate.message, level: duplicate.level }
	const attempt = {
		started: timestamp(2),
		duration: 6,
		status: 'error',
		error: null,
		user: null,
	}
	const finished: BuildDetail = {
		...detail,
		events: streamed.events,
		attempts: [
			{ ...attempt, id: 'first', logs: [retained, retained, retained] },
			{ ...attempt, id: 'second', logs: [retained] },
		],
	}
	const all = buildLines(finished)
	expect(all.filter((l) => l.text === 'retry').map((l) => l.attemptId)).toEqual(
		['first', 'first', 'first', 'second'],
	)
	expect(all.filter((l) => l.text === 'Valid manifest')).toHaveLength(1)
	expect(checkResults(finished).map((c) => c.kind)).toEqual([
		'manifest',
		'bundle',
	])
	const url = buildsHref(
		'team',
		{ executor: true, line: 3, endLine: 6, log: true },
		detail.run.id,
	)
	const view = buildView(new URL(url, 'https://kody.test').search)
	expect(view).toMatchObject({ executor: true, line: 3, endLine: 6, log: true })
	const html = report(streamed, view)
	expect(html).toContain('Copy link to lines 3 to 6')
	expect(html).toContain('executor=1')
	expect(html).not.toContain('Reading the uploaded tree.')
})

test('a compiler batch goes to its own overlapping stage without counting a finished check', () => {
	const ongoing: BuildDetail = {
		...detail,
		run: {
			...detail.run,
			active: true,
			state: 'active',
			ended: null,
			error: null,
		},
		result: null,
		events: [
			{
				seq: 1,
				at: timestamp(1),
				phase: 'checks_typecheck_started',
				message: 'Typecheck started.',
			},
			{
				seq: 2,
				at: timestamp(2),
				phase: 'checks_bundle_started',
				message: 'Bundle started.',
			},
			{
				seq: 3,
				at: timestamp(3),
				phase: 'output',
				message: '',
				outputLines: 1,
				output: [
					{
						source: 'check',
						level: 'error',
						message: 'src/lib.ts:13:7 missing export',
						batch: { kind: 'typecheck', index: 3, total: 5 },
					},
				],
			},
		],
	}
	expect(checkResults(ongoing)).toEqual([])
	const view = report(ongoing)
	expect(view).toContain('1 of 5 batches finished')
	expect(view).toContain('View error in log')
	expect(view).toContain('/@team/shop/tree/abcdef1234567890/src/lib.ts#L13')
	expect(
		report({
			...ongoing,
			events: [
				...ongoing.events,
				{
					at: timestamp(4),
					seq: 4,
					message: 'Retrying',
					phase: 'retry',
				},
			],
		}),
	).not.toContain('View error in log')
	expect(buildLines(ongoing).at(-1)).toMatchObject({
		label: 'Typecheck 3/5',
		stage: 's1',
		executor: true,
		level: 'error',
	})
})

test('public result and diagnostic links still point to the same line when live checks are hidden', () => {
	const manifest = { kind: 'manifest', ok: true, message: 'Manifest\nOK' }
	const failure = {
		kind: 'typecheck',
		ok: false,
		message: 'src/foo.ts:2:3 unexpected type',
	}
	const finished: BuildDetail = {
		...detail,
		result: { checks: [manifest, failure], notices: ['Outdated dependency'] },
		events: [
			detail.events[0]!,
			{
				seq: 2,
				at: timestamp(2),
				phase: 'output',
				message: '',
				outputLines: 2,
				output: [
					{
						source: 'check',
						level: 'info',
						message: manifest.message,
						check: { kind: 'manifest', ok: true },
					},
				],
			},
		],
	}
	const visible = buildLines(finished)
	const restricted = buildLines({
		...finished,
		canViewWorkflow: false,
		events: finished.events.map(({ output: _output, ...event }) => event),
	})
	for (const text of [
		failure.message,
		'Outdated dependency',
		'Checks failed',
	]) {
		const number = visible.find((line) => line.text === text)?.number
		expect(number).toBeDefined()
		expect(restricted.find((line) => line.number === number)?.text).toBe(text)
	}
	expect(visible.filter((line) => line.text === 'Manifest')).toHaveLength(1)
})
