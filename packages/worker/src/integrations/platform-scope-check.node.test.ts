import { expect, test } from 'vitest'
import {
	isPlatformScopeName,
	platformScopeGrantMatches,
} from './platform-scope-check.ts'

const requested = ['tasks:read', 'https://service.example/auth/drafts.create']
const scope = requested.join(' ')
const renewal = {
	scopes: requested,
	source: 'token-response' as const,
	checkedAt: '2026-12-01T00:00:00.000Z',
}

test('an exact grant needs individual, unambiguous scope names', () => {
	for (const name of requested) expect(isPlatformScopeName(name)).toBe(true)
	for (const name of [
		'',
		'one two',
		'one,two',
		'one\ttwo',
		'a"b',
		'a\\b',
		'a\n',
		'á',
	]) {
		expect(isPlatformScopeName(name)).toBe(false)
		expect(
			platformScopeGrantMatches({
				requested: [name],
				payload: { scope: name },
			}),
		).toBe(false)
	}
	expect(
		platformScopeGrantMatches({ requested: [], payload: { scope: '' } }),
	).toBe(false)
	expect(
		platformScopeGrantMatches({
			requested: ['a', 'a'],
			payload: { scope: 'a a' },
		}),
	).toBe(false)
})

test('strict grants allow reordering but never extra, partial, missing or ambiguous permissions', () => {
	expect(
		platformScopeGrantMatches({
			requested,
			payload: { scope: requested.toReversed().join(' ') },
		}),
	).toBe(true)
	for (const value of [
		undefined,
		null,
		requested,
		{},
		0,
		'',
		requested[0],
		scope + ' extra',
		scope.toUpperCase(),
		scope + ' ',
		requested.join(','),
		requested.join('\t'),
		requested.join('  '),
	]) {
		expect(
			platformScopeGrantMatches({ requested, payload: { scope: value } }),
		).toBe(false)
		expect(
			platformScopeGrantMatches({
				requested,
				payload: { scope: value },
				renewal,
			}),
		).toBe(false)
	}
	expect(
		platformScopeGrantMatches({
			requested: ['a', 'b'],
			payload: { scope: 'a a' },
		}),
	).toBe(false)
})

test('only a renewal of the same verified grant can omit the scope field', () => {
	expect(platformScopeGrantMatches({ requested, payload: {} })).toBe(false)
	expect(platformScopeGrantMatches({ requested, payload: {}, renewal })).toBe(
		true,
	)
	for (const old of [
		null,
		{ ...renewal, scopes: ['other'] },
		{ ...renewal, source: 'github-x-oauth-scopes' as const },
	]) {
		expect(
			platformScopeGrantMatches({ requested, payload: {}, renewal: old }),
		).toBe(false)
		expect(
			platformScopeGrantMatches({
				requested,
				payload: { scope },
				renewal: old,
			}),
		).toBe(false)
	}
})
