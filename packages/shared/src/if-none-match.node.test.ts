import { expect, test } from 'vitest'
import { ifNoneMatchHits } from './if-none-match.ts'

const etag = '"abc123:public/pack.json"'

test('ifNoneMatchHits matches strong and weak forms of the same tag', () => {
	expect(ifNoneMatchHits(etag, etag)).toBe(true)
	expect(ifNoneMatchHits(`W/${etag}`, etag)).toBe(true)
	expect(ifNoneMatchHits(etag, `W/${etag}`)).toBe(true)
	expect(ifNoneMatchHits(`W/${etag}`, `W/${etag}`)).toBe(true)
})

test('ifNoneMatchHits finds the tag anywhere in a comma-separated list', () => {
	expect(ifNoneMatchHits(`"stale", ${etag}`, etag)).toBe(true)
	expect(ifNoneMatchHits(`"stale",W/${etag}`, etag)).toBe(true)
	expect(ifNoneMatchHits(`"stale", W/"older"`, etag)).toBe(false)
})

test('ifNoneMatchHits treats * as matching any current representation', () => {
	expect(ifNoneMatchHits('*', etag)).toBe(true)
	expect(ifNoneMatchHits(' * ', etag)).toBe(true)
})

test('ifNoneMatchHits rejects missing headers, other tags and tag substrings', () => {
	expect(ifNoneMatchHits(null, etag)).toBe(false)
	expect(ifNoneMatchHits('', etag)).toBe(false)
	expect(ifNoneMatchHits('"other"', etag)).toBe(false)
	expect(ifNoneMatchHits('abc123:public/pack.json', etag)).toBe(false)
	expect(ifNoneMatchHits('"prefix,abc123:public/pack.json,suffix"', etag)).toBe(
		false,
	)
})
