type JsonAuthFailureScalar = string | number | boolean | null

export type JsonAuthFailureRule = {
	equals?: Record<string, JsonAuthFailureScalar>
	field?: string
	values?: Array<string>
}

export type AuthFailureDetectionRule = {
	json?: JsonAuthFailureRule
	htmlResponseHosts?: Array<string>
}

export function matchesJsonAuthFailureRule(
	body: unknown,
	rule: JsonAuthFailureRule | null | undefined,
): boolean {
	if (!rule || !body || typeof body !== 'object' || Array.isArray(body)) {
		return false
	}
	const record = body as Record<string, unknown>
	let hasCondition = false
	if (rule.equals) {
		for (const [key, expected] of Object.entries(rule.equals)) {
			hasCondition = true
			if (!Object.hasOwn(record, key) || record[key] !== expected) {
				return false
			}
		}
	}
	if (
		typeof rule.field === 'string' &&
		rule.field.length > 0 &&
		Array.isArray(rule.values) &&
		rule.values.length > 0
	) {
		hasCondition = true
		if (!Object.hasOwn(record, rule.field)) return false
		const actual = record[rule.field]
		if (typeof actual !== 'string' || !rule.values.includes(actual)) {
			return false
		}
	}
	return hasCondition
}

export function isHtmlAuthFailureResponse(
	response: Pick<Response, 'url'>,
	contentType: string,
	htmlResponseHosts: ReadonlyArray<string> | null | undefined,
): boolean {
	if (!htmlResponseHosts || htmlResponseHosts.length === 0) return false
	if (!contentType.toLowerCase().includes('text/html')) return false
	let responseHost: string
	try {
		responseHost = new URL(response.url).hostname.trim().toLowerCase()
	} catch {
		return false
	}
	if (!responseHost) return false
	return htmlResponseHosts.some(
		(host) => host.trim().toLowerCase() === responseHost,
	)
}
