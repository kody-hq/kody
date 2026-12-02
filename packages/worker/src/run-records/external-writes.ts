/**
 * Non-idempotent outbound writes a run made through Kody's credentialed fetch
 * boundary. A workflow step that fails after one does not retry from the
 * start, because a retry would send the write again.
 */
export type RunExternalWrite = {
	method: string
	/** Origin and path of the request as the code wrote it (no query). */
	target: string
	status: number
	at: string
}

const readOnlyMethods = new Set(['GET', 'HEAD', 'OPTIONS'])
const maxListedWrites = 10
const notExternalWrites = new WeakSet<Response>()

export function isExternalWriteRequest(request: Request) {
	return !readOnlyMethods.has(request.method.toUpperCase())
}

/**
 * Exclude a response from write counting, for example a token mint whose
 * sealed token is only good for this attempt anyway.
 */
export function markNotExternalWrite(response: Response) {
	notExternalWrites.add(response)
	return response
}

/**
 * A write counts once the service answered, unless it said 429 or 5xx (the
 * write did not take, so a retry is the right recovery).
 */
export function externalWriteFor(
	request: Request,
	response: Response,
	now = new Date(),
): RunExternalWrite | null {
	if (!isExternalWriteRequest(request)) return null
	if (notExternalWrites.has(response)) return null
	if (response.status === 429 || response.status >= 500) return null
	const url = new URL(request.url)
	return {
		method: request.method.toUpperCase(),
		target: `${url.origin}${url.pathname}`,
		status: response.status,
		at: now.toISOString(),
	}
}

export function externalWriteCount(
	metadata: Record<string, unknown> | null | undefined,
) {
	const count = metadata?.side_effect_count
	return typeof count === 'number' && Number.isFinite(count) && count > 0
		? Math.floor(count)
		: 0
}

export function listedExternalWrites(
	metadata: Record<string, unknown> | null | undefined,
): Array<RunExternalWrite> {
	const writes = metadata?.side_effect_writes
	return Array.isArray(writes) ? (writes as Array<RunExternalWrite>) : []
}

export function withExternalWrite(
	metadata: Record<string, unknown>,
	write: RunExternalWrite,
): Record<string, unknown> {
	return {
		...metadata,
		side_effect_count: externalWriteCount(metadata) + 1,
		side_effect_writes: [...listedExternalWrites(metadata), write].slice(
			-maxListedWrites,
		),
	}
}

/** Keeps recorded writes when a finish replaces a run's metadata. */
export function withPreservedExternalWrites(
	next: Record<string, unknown>,
	previous: Record<string, unknown>,
): Record<string, unknown> {
	if (externalWriteCount(previous) <= externalWriteCount(next)) return next
	return {
		...next,
		side_effect_count: externalWriteCount(previous),
		side_effect_writes: listedExternalWrites(previous),
	}
}
