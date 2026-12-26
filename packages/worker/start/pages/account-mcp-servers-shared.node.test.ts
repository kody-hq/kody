import { expect, test } from 'vitest'
import {
	discoveredToolCount,
	readOAuthResultFromHref,
	stateLabel,
	stateColor,
} from './account-mcp-servers-shared.tsx'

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

test('discovery counts stay visible through blocked sign-in without implying tool access', () => {
	const server = {
		state: 'authorization_failed',
		connected: false,
		toolCount: 3,
	}
	expect(discoveredToolCount(server)).toBe(3)
	expect(discoveredToolCount({ ...server, toolCount: 0 })).toBe(0)
	expect(
		discoveredToolCount({ ...server, state: 'ready', connected: true }),
	).toBe(3)
	expect(discoveredToolCount({ ...server, state: 'unknown' })).toBeNull()
	expect(discoveredToolCount({ ...server, state: 'authenticating' })).toBeNull()
})

test('an OAuth metadata refusal takes priority over discovery but never over disabled', () => {
	const blocked = {
		state: 'authorization_failed',
		enabled: true,
		error: 'Could not verify settings.',
	}
	expect(stateLabel(blocked)).toBe('Sign-in blocked')
	expect(stateColor(blocked)).toBe(stateColor({ ...blocked, state: 'failed' }))
	expect(stateLabel({ ...blocked, enabled: false })).toBe('Disabled')
	expect(stateLabel({ ...blocked, state: 'ready', error: null })).toBe(
		'Connected',
	)
})
