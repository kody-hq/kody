export const sessionGuestClaimPath = '/claim'

export function redactGuestClaimLinks(value: string) {
	return value.replace(/(\/claim\/)[a-z2-9]{24}(?![a-z2-9])/gi, '$1[REDACTED]')
}

export function redactGuestClaimLinksInPayload<T>(input: T): T | null {
	const seen = new WeakSet<object>()
	function scrub(value: unknown): boolean {
		if (!value || typeof value !== 'object' || seen.has(value)) return true
		seen.add(value)
		for (const key of Object.keys(value)) {
			const property = Object.getOwnPropertyDescriptor(value, key)
			if (!property || !('value' in property)) return false
			const entry: unknown = property.value
			if (typeof entry === 'string') {
				const redacted = redactGuestClaimLinks(entry)
				if (
					redacted !== entry &&
					(!Reflect.defineProperty(value, key, { value: redacted }) ||
						Reflect.get(value, key) !== redacted)
				) {
					return false
				}
			} else if (!scrub(entry)) {
				return false
			}
			const redactedKey = redactGuestClaimLinks(key)
			if (redactedKey !== key) {
				const scrubbed = Object.getOwnPropertyDescriptor(value, key)
				if (
					!scrubbed ||
					(!Object.hasOwn(value, redactedKey) &&
						!Reflect.defineProperty(value, redactedKey, scrubbed)) ||
					!Reflect.deleteProperty(value, key) ||
					Object.hasOwn(value, key)
				) {
					return false
				}
			}
		}
		return true
	}
	try {
		if (typeof input === 'string') return redactGuestClaimLinks(input) as T
		return scrub(input) ? input : null
	} catch {
		return null
	}
}
