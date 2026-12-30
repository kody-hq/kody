/**
 * Creates the log lake for one environment (decision 0114): an R2 bucket with
 * its Basin catalog, one stream, and a table per kind of log. It creates only
 * what is missing and never changes or deletes anything.
 *
 *   node tools/log-lake/provision.ts --env production [--apply]
 *
 * Reads CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, plus
 * LOG_LAKE_CATALOG_TOKEN, which the sink stores to write its table.
 */
import {
	logLakeSchema,
	type LogLakeKind,
} from '../../packages/worker/src/log-lake/record.ts'
import { isExecutedDirectly } from '../node-runtime.ts'

export type LogLakeEnvironment = 'production' | 'preview'

const kinds: ReadonlyArray<LogLakeKind> = ['org_audit']
const environments: ReadonlyArray<string> = ['production', 'preview']

export type LogLakeApi = (
	method: 'GET' | 'POST',
	path: string,
	body?: unknown,
) => Promise<{ status: number; result: unknown }>

type Named = { id: string; name: string }

/** Stream, sink and pipeline names allow only letters, digits and `_`. */
export function logLakeNames(environment: LogLakeEnvironment) {
	const suffix = environment === 'production' ? '' : `_${environment}`
	return {
		bucket: `kody-logs${suffix.replace('_', '-')}`,
		stream: `kody_logs${suffix}`,
		sink: (kind: LogLakeKind) => `kody_logs${suffix}_${kind}_sink`,
		pipeline: (kind: LogLakeKind) => `kody_logs${suffix}_${kind}`,
	}
}

export async function provisionLogLake(input: {
	environment: LogLakeEnvironment
	accountId: string
	api: LogLakeApi
	apply: boolean
	catalogToken: string | undefined
	log: (line: string) => void
}): Promise<{ streamId: string | null }> {
	const { api, apply, log } = input
	const names = logLakeNames(input.environment)

	async function create(label: string, path: string, body?: unknown) {
		log(`${apply ? 'create' : 'would create'} ${label}`)
		if (!apply) return null
		const { status, result } = await api('POST', path, body)
		if (status >= 300) throw new Error(`Creating ${label} failed: ${status}`)
		return result as Partial<Named> | null
	}
	async function read(path: string) {
		const { status, result } = await api('GET', path)
		if (status === 404) return null
		if (status >= 300) throw new Error(`Reading ${path} failed: ${status}`)
		return (result ?? {}) as { status?: string }
	}
	async function named(type: 'streams' | 'sinks' | 'pipelines') {
		const { status, result } = await api(
			'GET',
			`/pipelines/v1/${type}?per_page=100`,
		)
		if (status >= 300) throw new Error(`Listing ${type} failed: ${status}`)
		return new Map(
			(result as Array<Named>).map((item) => [item.name, item.id] as const),
		)
	}

	const streams = await named('streams')
	const sinks = await named('sinks')
	const pipelines = await named('pipelines')
	if (
		apply &&
		!input.catalogToken &&
		kinds.some((kind) => !sinks.has(names.sink(kind)))
	) {
		throw new Error('Set LOG_LAKE_CATALOG_TOKEN before creating a sink.')
	}

	if (!(await read(`/r2/buckets/${names.bucket}`))) {
		await create(`bucket ${names.bucket}`, '/r2/buckets', {
			name: names.bucket,
		})
	}
	// A disabled catalog still answers, but accepts no writes.
	const catalog = await read(`/r2-catalog/${names.bucket}`)
	if (catalog?.status !== 'active') {
		await create(
			`catalog for ${names.bucket}`,
			`/r2-catalog/${names.bucket}/enable`,
		)
	}
	let streamId = streams.get(names.stream) ?? null
	if (!streamId) {
		const stream = await create(
			`stream ${names.stream}`,
			'/pipelines/v1/streams',
			{
				name: names.stream,
				format: { type: 'json' },
				// Only Workers bound to the stream may write to it.
				http: { enabled: false, authentication: true },
				worker_binding: { enabled: true },
				schema: logLakeSchema,
			},
		)
		streamId = stream?.id ?? null
	}
	for (const kind of kinds) {
		const sink = names.sink(kind)
		if (!sinks.has(sink)) {
			await create(`sink ${sink}`, '/pipelines/v1/sinks', {
				name: sink,
				type: 'r2_data_catalog',
				format: { type: 'parquet', compression: 'zstd' },
				config: {
					account_id: input.accountId,
					bucket: names.bucket,
					namespace: 'logs',
					table_name: kind,
					token: input.catalogToken,
					rolling_policy: {
						file_size_bytes: 100 * 1024 * 1024,
						interval_seconds: 300,
					},
				},
			})
		}
		const pipeline = names.pipeline(kind)
		if (!pipelines.has(pipeline)) {
			await create(`pipeline ${pipeline}`, '/pipelines/v1/pipelines', {
				name: pipeline,
				sql: `INSERT INTO ${sink} SELECT * FROM ${names.stream} WHERE kind = '${kind}'`,
			})
		}
	}
	return { streamId }
}

function cloudflareApi(accountId: string, apiToken: string): LogLakeApi {
	return async (method, path, body) => {
		const response = await fetch(
			`https://api.cloudflare.com/client/v4/accounts/${accountId}${path}`,
			{
				method,
				headers: {
					authorization: `Bearer ${apiToken}`,
					'content-type': 'application/json',
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				signal: AbortSignal.timeout(30_000),
			},
		)
		const payload = (await response.json().catch(() => null)) as {
			result?: unknown
		} | null
		return { status: response.status, result: payload?.result ?? null }
	}
}

function requiredEnv(name: string) {
	const value = process.env[name]?.trim()
	if (!value) throw new Error(`Set ${name}.`)
	return value
}

async function main(argv: Array<string>) {
	const environment = argv[argv.indexOf('--env') + 1]
	if (!argv.includes('--env') || !environments.includes(environment ?? '')) {
		throw new Error('Pass --env production or --env preview.')
	}
	const accountId = requiredEnv('CLOUDFLARE_ACCOUNT_ID')
	const { streamId } = await provisionLogLake({
		environment: environment as LogLakeEnvironment,
		accountId,
		api: cloudflareApi(accountId, requiredEnv('CLOUDFLARE_API_TOKEN')),
		apply: argv.includes('--apply'),
		catalogToken: process.env.LOG_LAKE_CATALOG_TOKEN?.trim() || undefined,
		log: (line) => console.log(line),
	})
	if (streamId) {
		console.log('Add to each Worker that binds AUDIT_DB:')
		console.log(
			JSON.stringify({
				pipelines: [{ binding: 'LOG_LAKE_STREAM', stream: streamId }],
			}),
		)
	}
}

if (isExecutedDirectly(import.meta.url)) {
	await main(process.argv.slice(2))
}
