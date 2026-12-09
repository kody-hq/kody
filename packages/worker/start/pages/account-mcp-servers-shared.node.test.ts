import { expect, test } from 'vitest'
import { readOAuthResultFromHref } from './account-mcp-servers-shared.tsx'

test('readOAuthResultFromHref ignores untrusted reason text on auth=error', () => {
	expect(
		readOAuthResultFromHref(
			'/@acme/-/mcp-servers?auth=error&reason=Your%20account%20is%20locked%2C%20visit%20evil.example',
		),
	).toEqual({
		message: 'MCP server authorization failed.',
		tone: 'error',
	})
	expect(readOAuthResultFromHref('/@acme/-/mcp-servers?auth=error')).toEqual({
		message: 'MCP server authorization failed.',
		tone: 'error',
	})
})
