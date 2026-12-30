import { CloudflareRestClient } from './cloudflare-rest-client.ts'

export type WorkerObservabilityEnv = Partial<
	Pick<
		Env,
		| 'CLOUDFLARE_ACCOUNT_ID'
		| 'CLOUDFLARE_OBSERVABILITY_READ_TOKEN'
		| 'CLOUDFLARE_API_BASE_URL'
	>
>

export type WorkerObservabilityFilter = {
	key: string
	operation: 'eq' | 'includes' | 'regex'
	type: 'string'
	value: string
}

export const workerObservabilityTokenMissing =
	'not configured: needs CLOUDFLARE_OBSERVABILITY_READ_TOKEN (Account > Workers Observability: Read)'

export function asRecord(value: unknown): Record<string, unknown> | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null
	return value as Record<string, unknown>
}

export function workerEventRequestId(row: Record<string, unknown> | null) {
	const ids = [
		asRecord(row?.$metadata)?.requestId,
		asRecord(row?.$workers)?.requestId,
		row?.requestId,
	]
	for (const id of ids) {
		if (typeof id === 'string' && id.trim()) return id.trim()
	}
	return null
}

export async function queryWorkerObservability(input: {
	env: WorkerObservabilityEnv
	queryId: string
	fromMs: number
	toMs: number
	limit: number
	filters: Array<WorkerObservabilityFilter>
	fetcher?: Fetcher
}): Promise<
	| { kind: 'not_configured'; error: string }
	| { kind: 'query_failed'; status: number; body: unknown }
	| { kind: 'ok'; events: Array<unknown> }
> {
	const token = input.env.CLOUDFLARE_OBSERVABILITY_READ_TOKEN?.trim()
	if (!token)
		return { kind: 'not_configured', error: workerObservabilityTokenMissing }
	const accountId = input.env.CLOUDFLARE_ACCOUNT_ID?.trim()
	if (!accountId) {
		return {
			kind: 'not_configured',
			error:
				'not configured: needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_OBSERVABILITY_READ_TOKEN (Account > Workers Observability: Read)',
		}
	}
	const response = await new CloudflareRestClient({
		apiToken: token,
		baseUrl: input.env.CLOUDFLARE_API_BASE_URL,
		fetcher: input.fetcher,
	}).rawRequest({
		method: 'POST',
		path: `/client/v4/accounts/${encodeURIComponent(accountId)}/workers/observability/telemetry/query`,
		body: {
			queryId: input.queryId,
			timeframe: { from: input.fromMs, to: input.toMs },
			view: 'events',
			dry: true,
			limit: input.limit,
			parameters: {
				datasets: ['cloudflare-workers'],
				filters: input.filters,
				orderBy: { value: 'timestamp', order: 'desc' },
			},
		},
	})
	if (response.status < 200 || response.status >= 300) {
		return {
			kind: 'query_failed',
			status: response.status,
			body: response.body,
		}
	}
	const envelope = asRecord(response.body)
	const result = asRecord(envelope?.result)
	const events = asRecord(result?.events)?.events
	// An empty array is a healthy quiet window. A missing data set is not.
	if (
		envelope?.success !== true ||
		(envelope.errors !== undefined &&
			(!Array.isArray(envelope.errors) || envelope.errors.length > 0)) ||
		!Array.isArray(events)
	) {
		return { kind: 'query_failed', status: response.status, body: null }
	}
	return { kind: 'ok', events }
}
