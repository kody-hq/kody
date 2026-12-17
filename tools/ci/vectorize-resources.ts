import { CAPABILITY_EMBEDDING_DIMENSIONS } from '#worker/vectorize/embedding.ts'
import {
	CloudflareResourceError,
	cloudflareApiRequest,
	isTransientCloudflareGone,
} from './resource-utils.ts'
import { isRetryableCloudflareApiError } from './retry-classifiers.ts'

/**
 * Every metadata property a Vectorize query filters on. Vectorize only filters
 * on properties that have a metadata index, so a freshly created index without
 * these silently returns no matches.
 */
const vectorizeMetadataIndexProperties = [
	'kind',
	'userId',
	'status',
	'category',
	'domain',
] as const

const vectorizeIndexMetric = 'cosine'

type VectorizeClient = {
	accountId: string
	apiToken: string
	dryRun: boolean
	apiBaseUrl?: string
	fetcher?: typeof fetch
	sleep?: (ms: number) => Promise<void>
	maxAttempts?: number
	deadlineMs?: number
	now?: () => number
}

/**
 * Look the index up by name rather than scanning the list endpoint, which
 * pages once the account holds many preview indexes.
 */
async function vectorizeIndexExists(client: VectorizeClient, name: string) {
	try {
		const response = await cloudflareApiRequest<VectorizeIndexInfo>({
			...client,
			pathname: `/vectorize/v2/indexes/${encodeURIComponent(name)}`,
			method: 'GET',
		})
		return response.result?.name === name
	} catch (error) {
		if (isTransientCloudflareGone(error)) return false
		throw error
	}
}

type VectorizeIndexInfo = { name: string }

type VectorizeMetadataIndexList = {
	metadataIndexes?: Array<{ propertyName: string; indexType: string }>
}

/**
 * GET can succeed while metadata_index/list still returns 410 after a
 * recreate. Treat the index as ready only when metadata listing works.
 */
async function vectorizeIndexReady(client: VectorizeClient, name: string) {
	if (!(await vectorizeIndexExists(client, name))) return false
	try {
		await cloudflareApiRequest<VectorizeMetadataIndexList>({
			...client,
			pathname: `/vectorize/v2/indexes/${encodeURIComponent(name)}/metadata_index/list`,
			method: 'GET',
		})
		return true
	} catch (error) {
		if (isTransientCloudflareGone(error)) return false
		throw error
	}
}

const vectorizeRecreateVisibleDelaysMs = [1_000, 2_000, 4_000, 8_000, 15_000]

function clientNow(client: VectorizeClient) {
	return (client.now ?? Date.now)()
}

function timeLeftMs(client: VectorizeClient) {
	if (client.deadlineMs === undefined) return Number.POSITIVE_INFINITY
	return client.deadlineMs - clientNow(client)
}

async function waitRespectingDeadline(
	client: VectorizeClient,
	delayMs: number,
	context: string,
) {
	const wait =
		client.sleep ??
		((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
	const left = timeLeftMs(client)
	if (left <= 0) {
		throw new Error(
			`Vectorize ${context} ran out of deadline before waiting ${String(delayMs)}ms.`,
		)
	}
	await wait(Math.min(delayMs, left))
}

/**
 * Re-creating a name that was deleted minutes earlier (a preview redeploy
 * after its cleanup) succeeds, but reads keep answering 410
 * vectorize.index.deleted for a while. Wait until the index is operable
 * (metadata list succeeds) before configuring it. Honors `deadlineMs` so a
 * stuck 410 cannot burn the whole preview job budget.
 */
async function waitForCreatedVectorizeIndex(
	client: VectorizeClient,
	name: string,
) {
	if (await vectorizeIndexReady(client, name)) return
	for (const delayMs of vectorizeRecreateVisibleDelaysMs) {
		if (timeLeftMs(client) <= 0) break
		console.error(
			`Waiting ${String(delayMs)}ms for new Vectorize index ${name} to be readable.`,
		)
		await waitRespectingDeadline(client, delayMs, `wait for ${name}`)
		if (await vectorizeIndexReady(client, name)) return
	}
	throw new Error(
		`Vectorize index ${name} did not become ready (index GET or metadata_index/list kept returning 404/410) past the wait window.`,
	)
}

/**
 * Readiness can flap: metadata_index/list succeeds once, then the next read
 * or metadata create on a recycled name answers 410 again. Retry the whole
 * ready-then-configure step a bounded number of times (#3715).
 */
async function configureVectorizeIndexWhenReady(
	client: VectorizeClient,
	name: string,
) {
	for (const delayMs of [...vectorizeRecreateVisibleDelaysMs, null]) {
		await waitForCreatedVectorizeIndex(client, name)
		try {
			await ensureVectorizeMetadataIndexes(client, name)
			return
		} catch (error) {
			if (delayMs == null || !isTransientCloudflareGone(error)) throw error
			if (timeLeftMs(client) <= 0) throw error
			console.error(
				`Vectorize index ${name} answered 404/410 after reading as ready; retrying metadata setup in ${String(delayMs)}ms.`,
			)
			await waitRespectingDeadline(
				client,
				delayMs,
				`retry metadata setup for ${name}`,
			)
		}
	}
}

async function ensureVectorizeMetadataIndexes(
	client: VectorizeClient,
	name: string,
): Promise<Array<string>> {
	const response = await cloudflareApiRequest<VectorizeMetadataIndexList>({
		...client,
		pathname: `/vectorize/v2/indexes/${encodeURIComponent(name)}/metadata_index/list`,
		method: 'GET',
	})
	const existing = new Set(
		(response.result?.metadataIndexes ?? []).map((entry) => entry.propertyName),
	)
	const created: Array<string> = []
	for (const propertyName of vectorizeMetadataIndexProperties) {
		if (existing.has(propertyName)) continue
		try {
			await cloudflareApiRequest({
				...client,
				pathname: `/vectorize/v2/indexes/${encodeURIComponent(name)}/metadata_index/create`,
				method: 'POST',
				body: { propertyName, indexType: 'string' },
			})
			created.push(propertyName)
			console.error(`Created Vectorize metadata index: ${name}.${propertyName}`)
		} catch (error) {
			if (!isMetadataIndexAlreadyExistsError(error)) throw error
			console.error(
				`Vectorize metadata index already exists: ${name}.${propertyName}`,
			)
		}
	}
	return created
}

/**
 * Add any missing metadata index to a long-lived index (production) without
 * ever creating, deleting, or recreating the index itself. Returns the
 * properties it created. Vectorize only filters vectors upserted after an
 * index exists, so a non-empty result means every vector needs a forced
 * re-upsert before filtered queries see it.
 */
export async function ensureExistingVectorizeMetadataIndexes(
	input: VectorizeClient & { name: string },
): Promise<{ created: Array<string> }> {
	if (input.dryRun) {
		console.error(`[dry-run] ensure Vectorize metadata indexes: ${input.name}`)
		return { created: [] }
	}
	try {
		return { created: await ensureVectorizeMetadataIndexes(input, input.name) }
	} catch (error) {
		throw new CloudflareResourceError(
			'vectorize',
			input.name,
			`Failed to ensure Vectorize metadata indexes on ${input.name}: ${
				error instanceof Error ? error.message : String(error)
			}`,
			{ cause: error },
		)
	}
}

function isMetadataIndexAlreadyExistsError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error)
	return /already exists/i.test(message)
}

async function createVectorizeIndex(client: VectorizeClient, name: string) {
	await cloudflareApiRequest({
		...client,
		pathname: '/vectorize/v2/indexes',
		method: 'POST',
		body: {
			name,
			config: {
				dimensions: CAPABILITY_EMBEDDING_DIMENSIONS,
				metric: vectorizeIndexMetric,
			},
		},
	})
	console.error(`Created Vectorize index: ${name}`)
}

/**
 * Delete-by-name then create once. Used when configure keeps answering 410
 * after the flap-retry window — a stuck soft-deleted name will not converge
 * with more sleeps (#3718 #3712 #3674).
 */
async function recreateVectorizeIndexOnce(
	input: VectorizeClient & { name: string },
) {
	if (input.dryRun) {
		console.error(`[dry-run] recreate Vectorize index once: ${input.name}`)
		return { name: input.name }
	}
	console.error(
		`Recreating Vectorize index once after persistent 404/410: ${input.name}`,
	)
	try {
		await cloudflareApiRequest({
			...input,
			pathname: `/vectorize/v2/indexes/${encodeURIComponent(input.name)}`,
			method: 'DELETE',
		})
		console.error(`Deleted Vectorize index before recreate: ${input.name}`)
	} catch (error) {
		if (!isTransientCloudflareGone(error)) throw error
		console.error(`Vectorize index already gone before recreate: ${input.name}`)
	}
	await createVectorizeIndex(input, input.name)
	return { name: input.name }
}

/**
 * Create the Vectorize index (384-dimension cosine, matching
 * `CAPABILITY_EMBEDDING_DIMENSIONS`) when missing, then make sure every
 * metadata index the query filters need exists. Idempotent. On persistent
 * 410 during configure after the flap retries, deletes and recreates the
 * index once, then configures again.
 */
export async function ensureVectorizeIndex(
	input: VectorizeClient & { name: string },
) {
	if (input.dryRun) {
		console.error(`[dry-run] ensure Vectorize index: ${input.name}`)
		return { name: input.name, created: false }
	}
	let created = false
	try {
		if (await vectorizeIndexExists(input, input.name)) {
			console.error(`Vectorize index exists: ${input.name}`)
		} else {
			await createVectorizeIndex(input, input.name)
			created = true
		}
		// Wait even when GET already succeeded: metadata_index/list can still
		// answer 410 briefly after create/recreate on a recycled preview name.
		try {
			await configureVectorizeIndexWhenReady(input, input.name)
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			const persistentGone =
				isTransientCloudflareGone(error) ||
				/kept returning 404\/410/.test(message)
			if (!persistentGone) throw error
			await recreateVectorizeIndexOnce(input)
			created = true
			await configureVectorizeIndexWhenReady(input, input.name)
		}
	} catch (error) {
		if (error instanceof CloudflareResourceError) throw error
		throw new CloudflareResourceError(
			'vectorize',
			input.name,
			`Failed to ensure Vectorize index ${input.name}: ${
				error instanceof Error ? error.message : String(error)
			}`,
			{ cause: error },
		)
	}
	return { name: input.name, created }
}

const vectorizeDeleteRetryDelaysMs = [2_000, 4_000, 8_000]

function isVectorizeDeleteTimeoutError(error: unknown) {
	if (!(error instanceof Error)) return false
	if (error.name === 'AbortError' || error.name === 'TimeoutError') return true
	const message = error.message
	return (
		/Cloudflare API request failed \((408|504|524)\)/.test(message) ||
		/timed?\s*out|timeout|ETIMEDOUT/i.test(message)
	)
}

/**
 * Delete a Vectorize index. An index that is already gone counts as success,
 * and the post-delete lookup is the source of truth for whether it is gone.
 * Bounded backoff retries handle Vectorize delete timeouts and transient
 * Cloudflare API errors.
 */
export async function deleteVectorizeIndex(
	input: VectorizeClient & { name: string },
) {
	if (input.dryRun) {
		console.error(`[dry-run] delete Vectorize index: ${input.name}`)
		return
	}
	try {
		if (!(await vectorizeIndexExists(input, input.name))) {
			console.error(`Vectorize index already deleted: ${input.name}`)
			return
		}
		const maxRetries =
			input.maxAttempts !== undefined
				? Math.max(0, input.maxAttempts - 1)
				: vectorizeDeleteRetryDelaysMs.length
		const retryDelays = vectorizeDeleteRetryDelaysMs.slice(0, maxRetries)
		for (const delayMs of [...retryDelays, null]) {
			let deleteError: unknown
			try {
				await cloudflareApiRequest({
					...input,
					pathname: `/vectorize/v2/indexes/${encodeURIComponent(input.name)}`,
					method: 'DELETE',
					maxAttempts: 1,
				})
			} catch (error) {
				deleteError = error
			}
			if (!(await vectorizeIndexExists(input, input.name))) {
				console.error(`Deleted Vectorize index: ${input.name}`)
				return
			}
			const retryable =
				isVectorizeDeleteTimeoutError(deleteError) ||
				isRetryableCloudflareApiError(deleteError)
			if (delayMs == null || !retryable || timeLeftMs(input) <= delayMs) {
				throw deleteError ?? new Error('index still exists after delete')
			}
			console.error(
				`Vectorize index delete for ${input.name} failed (${
					deleteError instanceof Error
						? deleteError.message
						: String(deleteError)
				}); retrying in ${String(delayMs)}ms.`,
			)
			await waitRespectingDeadline(
				input,
				delayMs,
				`retry delete for ${input.name}`,
			)
		}
	} catch (error) {
		throw new CloudflareResourceError(
			'vectorize',
			input.name,
			`Failed to delete Vectorize index ${input.name}: ${
				error instanceof Error ? error.message : String(error)
			}`,
			{ cause: error },
		)
	}
}
