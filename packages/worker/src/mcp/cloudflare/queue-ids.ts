import {
	CloudflareApiError,
	type CloudflareRestClient,
} from './cloudflare-rest-client.ts'

export type CloudflareQueueClient = Pick<CloudflareRestClient, 'rawRequest'>

/**
 * Maps names to IDs for queues returned with both fields on the first page
 * (up to 100 results). Callers handle missing names.
 *
 * Filters by name in one request. Walking the full list instead can skip a
 * queue near a page boundary when other queues are created or deleted between
 * page requests. `result_info` counts ignore the filter, so they are not used.
 */
export async function resolveQueueIds(
	client: CloudflareQueueClient,
	accountId: string,
	queueNames: ReadonlyArray<string>,
) {
	const response = await client.rawRequest({
		method: 'GET',
		path: `/client/v4/accounts/${encodeURIComponent(accountId)}/queues`,
		query: { name: queueNames, per_page: '100' },
	})
	const body = response.body as {
		success?: boolean
		result?: Array<{ queue_id?: string; queue_name?: string }> | null
	} | null
	if (response.status >= 400 || !body?.success || !Array.isArray(body.result)) {
		throw new CloudflareApiError(
			`Failed to list Cloudflare Queues (${String(response.status)}).`,
			{ status: response.status },
		)
	}
	const ids = new Map<string, string>()
	for (const queue of body.result) {
		if (queue.queue_id && queue.queue_name) {
			ids.set(queue.queue_name, queue.queue_id)
		}
	}
	return ids
}
