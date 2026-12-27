/**
 * Search requests can include private queries, saved content and summaries.
 * Request no AI Gateway logs and bypass its cache on every batch.
 * Cloudflare can still retain usage and billing metadata.
 */
export function searchGatewayOptions(id: string) {
	return {
		id,
		collectLog: false,
		skipCache: true,
	} as const satisfies GatewayOptions
}

/**
 * Upstream messages can echo search input. Use only fixed labels in errors,
 * logs and telemetry. Workers AI can prefix a message with a numeric code.
 */
export function classifySearchAiFailure(error: unknown) {
	const message =
		error instanceof Error
			? error.message
			: typeof error === 'string'
				? error
				: ''
	// Unified Billing, the daily allocation and temporary capacity can all
	// produce a 429. The binding may expose only the internal error code.
	if (/^(?:AiGatewayError:\s*)?(?:429|2018|3036|3040)\b/i.test(message)) {
		return 'ai-rate-limited'
	}
	if (/^402\b|insufficient (?:balance|credits)/i.test(message)) {
		return 'ai-insufficient-balance'
	}
	if (
		/^40[13]\b|gateway authentication|unauthorized|forbidden/i.test(message)
	) {
		return 'ai-authentication-failed'
	}
	if (/rate limit|too many requests/i.test(message)) {
		return 'ai-rate-limited'
	}
	if (/^5\d\d\b|unavailable/i.test(message)) return 'ai-unavailable'
	return 'ai-request-failed'
}
