import { expect, test } from 'vitest'
import {
	findPlaceholderMatches,
	findPlaceholders,
	forEachScannableModule,
} from './module-placeholder-scan.ts'

test('only runtime-supported scopes count as concrete Key placeholders', () => {
	const text = [
		'{{secret:invalid|scope=foo|ref=abc}}',
		'{{secret:invalid|scope=foo}}',
		'{{secret-basic:username=invalid,password=invalid|scope=foo}}',
		'{{secret:valid|scope=session|ref=abc}}',
		'{{secret-basic:username=user,password=password|scope=package}}',
	].join(' ')
	expect(
		findPlaceholderMatches(text).map(({ names, scope }) => ({ names, scope })),
	).toEqual([
		{ names: ['valid'], scope: 'session' },
		{ names: ['user', 'password'], scope: 'package' },
	])
	expect(
		findPlaceholders(text).map((match) =>
			'names' in match ? match.names : [],
		),
	).toEqual([['valid'], ['user', 'password']])
})

test('placeholder matches use original offsets for percent-encoded URL tokens', () => {
	const path = '%7b{secret%3Apath_key}%7D'
	const query = '%7B%7B%73ecret%3Aquery%5Fkey%7D%7D'
	const text = `https://example.com/%20/${path}?key=${query}&escaped=%257B%257Bsecret%3Aignored%257D%257D`
	expect(
		findPlaceholderMatches(text).map(({ names, start, end }) => ({
			names,
			match: text.slice(start, end),
		})),
	).toEqual([
		{ names: ['path_key'], match: path },
		{ names: ['query_key'], match: query },
	])
})

test('forEachScannableModule finishes each async visit before the next module and before resolving', async () => {
	const events: Array<string> = []
	await forEachScannableModule(
		{
			'src/a.ts': 'export const a = 1\n',
			'src/b.ts': 'export const b = 2\n',
		},
		async (path) => {
			events.push(`start ${path}`)
			await new Promise((resolve) => setTimeout(resolve, 1))
			events.push(`end ${path}`)
		},
		{ sorted: true },
	)
	expect(events).toEqual([
		'start src/a.ts',
		'end src/a.ts',
		'start src/b.ts',
		'end src/b.ts',
	])
})
