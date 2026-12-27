/**
 * Machine-readable form of an HTTP 429, so `--json` consumers read when to
 * retry and which limit was hit without parsing the message.
 */
export type RateLimit = {
	retry_after_seconds?: number
	scope?: string
	limit?: number
	window_seconds?: number
}

/**
 * `undefined` unless the response is a 429 that says something about the limit.
 * Picks named fields only: `error.details` may carry its own `code`.
 */
export function readRateLimit(
	response: { status: number; headers: Headers },
	body: unknown,
): RateLimit | undefined {
	if (response.status !== 429) return undefined
	const error = isRecord(body) && isRecord(body.error) ? body.error : null
	const details = error && isRecord(error.details) ? error.details : {}
	const retryAfter =
		readRetryAfterSeconds(response.headers.get('retry-after')) ??
		readSeconds(details.retry_after_seconds) ??
		readSeconds(details.retryAfterSeconds)
	const windowSeconds =
		typeof details.window_seconds === 'number'
			? details.window_seconds
			: typeof details.windowSeconds === 'number'
				? details.windowSeconds
				: null
	const rateLimit: RateLimit = {
		...(retryAfter === null ? {} : { retry_after_seconds: retryAfter }),
		...(typeof details.scope === 'string' ? { scope: details.scope } : {}),
		...(typeof details.limit === 'number' ? { limit: details.limit } : {}),
		...(windowSeconds === null ? {} : { window_seconds: windowSeconds }),
	}
	return Object.keys(rateLimit).length > 0 ? rateLimit : undefined
}

/** The rate limit an error was built from, ready to spread into a JSON body. */
export function rateLimitOf(error: unknown): RateLimit | undefined {
	return (error as { rateLimit?: RateLimit } | null | undefined)?.rateLimit
}

/** `Retry-After`: delta seconds or an HTTP date. */
export function readRetryAfterSeconds(value: string | null): number | null {
	if (value === null) return null
	if (/^\d+$/.test(value)) {
		const seconds = Number(value)
		return Number.isSafeInteger(seconds) ? seconds : null
	}
	const [, day] =
		/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.exec(
			value,
		) ??
		/^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} \d{2}:\d{2}:\d{2} GMT$/.exec(
			value,
		) ??
		/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}| [1-9]) \d{2}:\d{2}:\d{2} \d{4}$/.exec(
			value,
		) ??
		[]
	if (!day) return null
	const at = Date.parse(value.endsWith(' GMT') ? value : `${value} GMT`)
	if (Number.isNaN(at) || new Date(at).getUTCDate() !== Number(day)) return null
	return Math.max(0, Math.ceil((at - Date.now()) / 1000))
}

export function parseJson(text: string): unknown {
	try {
		return JSON.parse(text)
	} catch {
		return null
	}
}

function readSeconds(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0
		? Math.ceil(value)
		: null
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}
