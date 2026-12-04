/**
 * RFC 9110 §13.1.2 If-None-Match: `*` or 1#entity-tag, compared with the weak
 * function, so `W/"x"` and `"x"` match. Opaque tags are quoted and may contain
 * commas, so the list is not split on every comma.
 */
export function ifNoneMatchHits(ifNoneMatch: string | null, etag: string) {
	if (!ifNoneMatch) return false
	const trimmed = ifNoneMatch.trim()
	if (trimmed === '*') return true
	const target = opaqueTag(etag.trim())
	for (const match of trimmed.matchAll(/(?:W\/)?"[^"]*"/g)) {
		if (opaqueTag(match[0]) === target) return true
	}
	return false
}

function opaqueTag(entityTag: string) {
	return entityTag.replace(/^W\//, '')
}
