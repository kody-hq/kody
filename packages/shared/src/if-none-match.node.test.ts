import { expect, test } from 'vitest'
import { ifNoneMatchMatches } from './if-none-match.ts'

const etag = '"abc123:public/pack.json"'

test.each([
	[etag, etag, true],
	[`W/${etag}`, etag, true],
	[etag, `W/${etag}`, true],
	[`W/${etag}`, `W/${etag}`, true],
	[`"stale", W/${etag}`, etag, true],
	[`"stale",${etag}`, etag, true],
	['*', etag, true],
	[' * ', etag, true],
	[null, etag, false],
	['', etag, false],
	['"stale"', etag, false],
	['W/"stale", "other"', etag, false],
	[etag.slice(1, -1), etag, false],
	[`"prefix,${etag.slice(1, -1)},suffix"`, etag, false],
] as const)(
	'compares If-None-Match %s with %s',
	(header, current, expected) => {
		expect(ifNoneMatchMatches(header, current)).toBe(expected)
	},
)
