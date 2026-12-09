export const sessionGuestClaimPath = '/claim'

export function redactGuestClaimLinks(value: string) {
	return value.replace(/(\/claim\/)[a-z2-9]{24}(?![a-z2-9])/gi, '$1[REDACTED]')
}

export function redactGuestClaimLinksInPayload<T>(input: T): T {
	const seen = new WeakSet<object>()
	function visit(value: unknown): unknown {
		if (typeof value === 'string') return redactGuestClaimLinks(value)
		if (!value || typeof value !== 'object' || seen.has(value)) return value
		seen.add(value)
		for (const [key, entry] of Object.entries(value)) {
			const redacted = visit(entry)
			if (redacted !== entry) Reflect.set(value, key, redacted)
		}
		return value
	}
	return visit(input) as T
}
