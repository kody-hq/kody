import type { GrantedScopes } from './granted-scopes.ts'

// The display parser accepts several provider dialects. For an enforced
// policy accept only individual ASCII names with one space between them.
// Commas and quotes are ambiguous across providers and are never delimiters.
export function isPlatformScopeName(name: string) {
	return /^[\x21\x23-\x2b\x2d-\x5b\x5d-\x7e]+$/.test(name)
}

export function isPlatformScopeSelection(requested: ReadonlyArray<string>) {
	return (
		requested.length > 0 &&
		new Set(requested).size === requested.length &&
		requested.every(isPlatformScopeName)
	)
}

export function platformScopeGrantMatches(input: {
	requested: ReadonlyArray<string>
	payload: Record<string, unknown>
	/** Only a renewal of the same grant can omit the response field. */
	renewal?: GrantedScopes | null
}) {
	if (!isPlatformScopeSelection(input.requested)) return false
	const wanted = new Set(input.requested)
	const matches = (granted: ReadonlyArray<string>) =>
		granted.length === wanted.size &&
		new Set(granted).size === wanted.size &&
		granted.every((name) => wanted.has(name))
	if (
		Object.hasOwn(input, 'renewal') &&
		(input.renewal?.source !== 'token-response' ||
			!matches(input.renewal.scopes))
	)
		return false
	if (!Object.hasOwn(input.payload, 'scope'))
		return input.renewal?.source === 'token-response'
	const value = input.payload.scope
	// Check length before splitting a provider-supplied string.
	return (
		typeof value === 'string' &&
		value.length === input.requested.join(' ').length &&
		matches(value.split(' '))
	)
}

export const scopeGrantRefusal =
	'The provider did not confirm exactly the permissions you selected. Kody did not save the new grant. Review access at the provider before reconnecting.'
