import type { CredentialPlacement } from './credential-inventory-scan.ts'

export type SecretPlaceholderRequestPart = 'body' | 'query' | 'path' | 'url'

export function requestPartOfPlacement(
	placement: CredentialPlacement,
): SecretPlaceholderRequestPart | null {
	switch (placement.type) {
		case 'body':
		case 'query':
		case 'path':
		case 'url':
			return placement.type
		case 'other':
			return placement.context === 'url-host' ? 'url' : null
		case 'header':
		case 'header-custom':
		case 'basic':
		case 'signing':
		case 'binding':
			return null
		default: {
			const exhaustive: never = placement
			throw new Error(`Unhandled placement: ${String(exhaustive)}`)
		}
	}
}
