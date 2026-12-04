import { setTimeout as delay } from 'node:timers/promises'
import type { EcpRunTiming } from '../../packages/shared/src/execution-context-protocol/frames.ts'
import { fixtures, type Fixture, type FixtureName } from './fixtures.ts'
import { assertHopBudget } from './hop-budget.ts'

const phaseFields = [
	'hopMs',
	'hopServerMs',
	'hopWireMs',
	'hopAccountStateMs',
	'hopWriteLeaseMs',
	'hopOperationMs',
	'hopDispatchMs',
	'hopLeaseMs',
	'hopNewConnections',
	'packageGraphMs',
	'hopSamplesDropped',
] as const

type Metric =
	| (typeof phaseFields)[number]
	| 'wallMs'
	| 'executeMs'
	| 'callMs'
	| 'setupMs'
type Target = 'cloud' | 'context'
type RunRecord = {
	id: string
	job_id: string | null
	name: string | null
	status: 'running' | 'success' | 'error'
	duration_ms: number | null
	metadata: {
		executionContext?: { timing?: EcpRunTiming }
		cloudCalls?: Partial<EcpRunTiming>
	}
}
type RunPage = { runs: Array<RunRecord>; next_cursor: string | null }
type ExecuteResponse = {
	isError: boolean
	content?: Array<{ type: string; text?: string }>
	structuredContent: {
		runId?: string
		ranOn?: { kind: Target; fellBackToCloud?: boolean }
		error?: unknown
		timing?: { serverTiming?: Array<{ name: string; durationMs: number }> }
		result?: { calls?: Array<number> }
	}
}
type Sample = {
	calls: Array<number>
	hops?: number
	metrics: Partial<Record<Metric, number>>
	cache?: string
}
export type BenchmarkRow = {
	fixture: FixtureName
	target: Target
	reps: number
	hops?: Array<number>
	calls: number
	metrics: Partial<Record<Metric, { p50: number; p95: number }>>
	cache: Record<string, number>
}
export type Benchmark = { version: 1; rows: Array<BenchmarkRow> }

export function benchmarkClient({
	origin,
	token,
	org,
}: {
	origin: string
	token: string
	org?: string
}) {
	const base = new URL(origin)
	if (base.hostname === 'kody.codes') base.hostname = 'api.kody.codes'
	else if (
		/^kody-[a-z0-9-]+\./.test(base.hostname) &&
		!/^[^.]+-api\./.test(base.hostname)
	) {
		base.hostname = base.hostname.replace('.', '-api.')
	}
	const sandbox =
		['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) ||
		/^kody-(?:pr-\d+|branch-[a-z0-9-]+)-api\.[a-z0-9-]+\.workers\.dev$/.test(
			base.hostname,
		)
	if (
		base.username ||
		base.password ||
		(base.protocol !== 'https:' && !(sandbox && base.protocol === 'http:'))
	) {
		throw new Error('Use an HTTPS API origin or a loopback development origin.')
	}
	return {
		sandbox,
		async request<T>(
			path: string,
			input: { params?: Record<string, string>; body?: unknown } = {},
		): Promise<T> {
			const url = new URL(path, base)
			if (org) url.searchParams.set('org', org)
			for (const [key, value] of Object.entries(input.params ?? {}))
				url.searchParams.set(key, value)
			const response = await fetch(url, {
				method: input.body === undefined ? 'GET' : 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
				},
				redirect: 'error',
				signal: AbortSignal.timeout(100_000),
				...(input.body === undefined
					? {}
					: { body: JSON.stringify(input.body) }),
			})
			if (!response.ok)
				throw new Error(`${path} returned HTTP ${response.status}`)
			return (await response.json()) as T
		},
	}
}

type Client = ReturnType<typeof benchmarkClient>

async function readRecord(client: Client, runId: string, since: string) {
	for (let attempt = 0; attempt < 15; attempt++) {
		let cursor: string | null = null
		do {
			const page: RunPage = await client.request('/v1/runs', {
				params: {
					surface: 'execute',
					since,
					error_triage: 'all',
					...(cursor ? { cursor } : {}),
				},
			})
			const record = page.runs.find((row) => row.id === runId)
			if (record?.status === 'success') return record
			if (record?.status === 'error')
				throw new Error('Fixture run record failed.')
			if (record) break
			cursor = page.next_cursor
		} while (cursor)
		await delay(1000)
	}
	throw new Error('Fixture did not settle in runList.')
}

function errorText(response: ExecuteResponse) {
	const error = response.structuredContent?.error
	const text =
		typeof error === 'string'
			? error
			: error
				? JSON.stringify(error)
				: (response.content ?? []).map((part) => part.text ?? '').join('\n')
	return text.slice(0, 2_000) || null
}

async function sample(
	client: Client,
	fixture: Fixture,
	context: string,
	target: Target,
): Promise<Sample> {
	const since = new Date(Date.now() - 60_000).toISOString()
	const startedAt = performance.now()
	const response = await client.request<ExecuteResponse>('/v1/execute', {
		body: {
			code: fixture.code,
			context: target === 'cloud' ? 'cloud' : context,
			idempotencyKey: crypto.randomUUID(),
		},
	})
	const wallMs = performance.now() - startedAt
	const reply = response.structuredContent
	if (
		response.isError ||
		!reply?.runId ||
		(reply.ranOn?.kind !== target && !(target === 'cloud' && !reply.ranOn))
	) {
		const detail = {
			isError: response.isError,
			runId: reply?.runId ?? null,
			ranOn: reply?.ranOn?.kind ?? null,
			fellBackToCloud: reply?.ranOn?.fellBackToCloud ?? null,
			error: errorText(response),
		}
		throw new Error(
			`${fixture.name} failed or ran on the wrong target (${target}): ${JSON.stringify(detail)}`,
		)
	}
	const record = await readRecord(client, reply.runId, since)
	const result = reply.result
	if (
		!Array.isArray(result?.calls) ||
		result.calls.some(
			(ms) => typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0,
		)
	) {
		throw new Error(`${fixture.name} returned no call timings.`)
	}
	const timing =
		target === 'cloud'
			? record.metadata.cloudCalls
			: record.metadata.executionContext?.timing
	const executeMs =
		timing?.executeMs ??
		reply.timing?.serverTiming?.find((phase) => phase.name === 'sandbox')
			?.durationMs
	const metrics: Sample['metrics'] = {
		wallMs,
		executeMs,
		setupMs: timing?.setupMs,
	}
	for (const field of phaseFields) metrics[field] = timing?.[field]
	return {
		calls: result.calls,
		hops: target === 'cloud' ? 0 : timing?.hopCount,
		metrics,
		cache: timing?.packageGraphCached ? 'hit' : timing?.packageGraphCacheMiss,
	}
}

function quantiles(values: Array<number>) {
	values.sort((left, right) => left - right)
	const at = (fraction: number) =>
		Number(values[Math.ceil(values.length * fraction) - 1]!.toFixed(2))
	return { p50: at(0.5), p95: at(0.95) }
}

export async function runBenchmark(input: {
	client: Client
	context: string
	packageName: string
	cloud: boolean
	writes: boolean
	reps: number
	budget?: boolean
}): Promise<Benchmark> {
	if (input.writes && !input.client.sandbox)
		throw new Error(
			'Write fixtures are restricted to PR previews and local origins.',
		)
	const rows = new Map<
		string,
		{ fixture: FixtureName; target: Target; samples: Array<Sample> }
	>()
	const targets: Array<Target> = input.cloud
		? ['context', 'cloud']
		: ['context']
	for (let i = 0; i < input.reps; i++) {
		for (const fixture of fixtures({
			...input,
			sourceTag: crypto.randomUUID(),
		})) {
			for (const target of targets) {
				const observed = await sample(
					input.client,
					fixture,
					input.context,
					target,
				)
				if (input.budget && target === 'context') {
					assertHopBudget(fixture.name, {
						hops: observed.hops,
						calls: observed.calls.length,
					})
				}
				const key = `${fixture.name}:${target}`
				const row = rows.get(key) ?? {
					fixture: fixture.name,
					target,
					samples: [],
				}
				row.samples.push(observed)
				rows.set(key, row)
			}
		}
	}
	return {
		version: 1,
		rows: Array.from(rows.values(), ({ fixture, target, samples }) => {
			const metrics: BenchmarkRow['metrics'] = {}
			for (const key of [
				'wallMs',
				'executeMs',
				'setupMs',
				...phaseFields,
			] as const) {
				const values = samples.flatMap(
					(observation) => observation.metrics[key] ?? [],
				)
				if (values.length === samples.length) metrics[key] = quantiles(values)
			}
			const calls = samples.flatMap((observation) => observation.calls)
			if (calls.length) metrics.callMs = quantiles(calls)
			const hops = samples.flatMap((observation) => observation.hops ?? [])
			const cache: Record<string, number> = {}
			for (const observation of samples) {
				if (observation.cache)
					cache[observation.cache] = (cache[observation.cache] ?? 0) + 1
			}
			return {
				fixture,
				target,
				reps: samples.length,
				hops:
					hops.length === samples.length
						? [...new Set(hops)].sort((a, b) => a - b)
						: undefined,
				calls: calls.length / samples.length,
				metrics,
				cache,
			}
		}),
	}
}

export function compare(before: Benchmark, after: Benchmark, tolerance = 0.2) {
	const lines = [
		'| Fixture | Target | Metric | Before p50 / p95 | After p50 / p95 |',
		'| --- | --- | --- | ---: | ---: |',
	]
	const regressions: Array<string> = []
	const key = (row: BenchmarkRow) => `${row.fixture} / ${row.target}`
	const nextRows = new Map(after.rows.map((row) => [key(row), row]))
	for (const base of before.rows) {
		const row = nextRows.get(key(base))
		if (!row) {
			regressions.push(`Missing ${key(base)}`)
			continue
		}
		const line = (metric: string, a: string, b: string) =>
			lines.push(
				`| ${base.fixture} | ${base.target} | ${metric} | ${a} | ${b} |`,
			)
		line('hops', base.hops?.join(', ') ?? 'n/a', row.hops?.join(', ') ?? 'n/a')
		line('calls', String(base.calls), String(row.calls))
		if (
			base.hops &&
			(!row.hops || Math.max(...row.hops) > Math.max(...base.hops))
		) {
			regressions.push(`${key(base)} hop count increased or missing`)
		}
		for (const metric of new Set([
			...Object.keys(base.metrics),
			...Object.keys(row.metrics),
		]) as Set<Metric>) {
			const a = base.metrics[metric]
			const b = row.metrics[metric]
			line(
				metric,
				a ? `${a.p50} / ${a.p95}` : 'n/a',
				b ? `${b.p50} / ${b.p95}` : 'n/a',
			)
			if (a && b && b.p50 > a.p50 * (1 + tolerance)) {
				regressions.push(
					`${key(base)} ${metric} p50 increased beyond tolerance`,
				)
			}
		}
		if (Object.keys(base.cache).length || Object.keys(row.cache).length) {
			line('graph cache', JSON.stringify(base.cache), JSON.stringify(row.cache))
		}
	}
	return { markdown: lines.join('\n'), regressions }
}

export async function reportRun(client: Client, runId: string) {
	return client
		.request(`/v1/runs/${encodeURIComponent(runId)}`, {
			params: { include_hop_samples: 'true' },
		})
		.then((data) => {
			const response = data as { hop_samples?: unknown }
			return { hop_samples: response.hop_samples ?? null }
		})
}

export async function report(client: Client, since: string) {
	const jobs = new Map<
		string,
		{
			job: string
			runs: number
			timed: number
			hops: number
			phases: Partial<Record<(typeof phaseFields)[number], number>>
			cacheMisses: Record<string, number>
		}
	>()
	let cursor: string | null = null
	do {
		const page: RunPage = await client.request('/v1/runs', {
			params: {
				surface: 'job',
				since,
				error_triage: 'all',
				...(cursor ? { cursor } : {}),
			},
		})
		for (const run of page.runs) {
			if (!run.job_id) continue
			const job = jobs.get(run.job_id) ?? {
				job: run.name ?? run.job_id,
				runs: 0,
				timed: 0,
				hops: 0,
				phases: {},
				cacheMisses: {},
			}
			job.runs++
			const timing = run.metadata.executionContext?.timing
			if (timing) {
				job.timed++
				job.hops += timing.hopCount ?? 0
				for (const field of phaseFields)
					job.phases[field] = (job.phases[field] ?? 0) + (timing[field] ?? 0)
				const miss = timing.packageGraphCacheMiss
				if (miss) job.cacheMisses[miss] = (job.cacheMisses[miss] ?? 0) + 1
			}
			jobs.set(run.job_id, job)
		}
		cursor = page.next_cursor
	} while (cursor)
	return Array.from(jobs.values(), (job) => ({
		...job,
		shareTimed: job.timed / job.runs,
	}))
}
