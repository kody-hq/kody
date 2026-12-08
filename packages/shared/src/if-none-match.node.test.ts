import { expect, test } from 'vitest'
import { ifNoneMatchMatches } from './if-none-match.ts'

const etag = '"abc123:public/pack.json"'

test('ifNoneMatchMatches uses weak comparison for strong and W/ tags', () => {
	expect(ifNoneMatchMatches(etag, etag)).toBe(true)
	expect(ifNoneMatchMatches(`W/${etag}`, etag)).toBe(true)
	expect(ifNoneMatchMatches(etag, `W/${etag}`)).toBe(true)
	expect(ifNoneMatchMatches(`W/${etag}`, `W/${etag}`)).toBe(true)
})

test('ifNoneMatchMatches matches any entry of a list and *', () => {
	expect(ifNoneMatchMatches(`"stale", W/${etag}`, etag)).toBe(true)
	expect(ifNoneMatchMatches(`"stale",${etag}`, etag)).toBe(true)
	expect(ifNoneMatchMatches('*', etag)).toBe(true)
	expect(ifNoneMatchMatches(' * ', etag)).toBe(true)
})

test('ifNoneMatchMatches rejects missing, different, and comma-embedded tags', () => {
	expect(ifNoneMatchMatches(null, etag)).toBe(false)
	expect(ifNoneMatchMatches('', etag)).toBe(false)
	expect(ifNoneMatchMatches('"stale"', etag)).toBe(false)
	expect(ifNoneMatchMatches('W/"stale", "other"', etag)).toBe(false)
	expect(ifNoneMatchMatches(etag.slice(1, -1), etag)).toBe(false)
	expect(ifNoneMatchMatches(`"prefix,${etag.slice(1, -1)},suffix"`, etag)).toBe(
		false,
	)
})
