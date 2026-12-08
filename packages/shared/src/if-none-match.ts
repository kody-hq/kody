/**
 * RFC 9110 13.1.2 If-None-Match: `*` or a comma-separated list of entity
 * tags, compared with weak comparison (a `W/` prefix on either side is
 * ignored). Opaque tags are quoted and may contain commas, so the list is
 * matched by quoted tag rather than split on every comma.
 */
export function ifNoneMatchMatches(ifNoneMatch: string | null, etag: string) {
	if (!ifNoneMatch) return false
	const trimmed = ifNoneMatch.trim()
	if (trimmed === '*') return true
	const target = etag.trim().replace(/^W\//, '')
	for (const match of trimmed.matchAll(/(?:W\/)?"[^"]*"/g)) {
		if (match[0].replace(/^W\//, '') === target) return true
	}
	return false
}
