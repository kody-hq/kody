export function tokenizeCapabilityKeywords(
	words: ReadonlyArray<string>,
): Array<string> {
	return Array.from(
		new Set(
			words
				.join(' ')
				.toLowerCase()
				.match(/[a-z0-9_]+/g)
				?.filter(Boolean) ?? [],
		),
	)
}

export function readMcpToolAnnotationHints(annotations: unknown): {
	readOnly: boolean
	idempotent: boolean
	destructive: boolean
} {
	const hints =
		annotations && typeof annotations === 'object'
			? (annotations as Record<string, unknown>)
			: {}
	return {
		readOnly: Boolean(hints['readOnlyHint']),
		idempotent: Boolean(hints['idempotentHint']),
		destructive: Boolean(hints['destructiveHint']),
	}
}
