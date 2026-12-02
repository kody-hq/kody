import { expect, test } from 'vitest'
import {
	readPreviewSeedOrigin,
	scopePreviewFirstPartyFiles,
} from './preview-seed-first-party-packages.ts'

test('first-party preview files move only the package itself into the seed scope', () => {
	const files = scopePreviewFirstPartyFiles({
		name: 'linear',
		scope: 'user-me',
		files: [
			{
				path: 'package.json',
				content: Buffer.from('{ "name": "@kody/linear" }\n'),
			},
			{
				path: 'README.md',
				content: Buffer.from(
					'Import `kody:@kody/linear/request`. MCP lives in @kody/linear-mcp.\n',
				),
			},
			{ path: 'assets/logo.png', content: Buffer.from([0x89, 0x50, 0, 1]) },
		],
	})
	expect(files).toEqual([
		{ path: 'package.json', content: '{ "name": "@user-me/linear" }\n' },
		{
			path: 'README.md',
			content:
				'Import `kody:@user-me/linear/request`. MCP lives in @kody/linear-mcp.\n',
		},
	])
})

test('first-party preview seeding refuses any origin but a workers.dev preview', () => {
	expect(
		readPreviewSeedOrigin('https://kody-pr-12.example-sub.workers.dev/'),
	).toBe('https://kody-pr-12.example-sub.workers.dev')
	for (const origin of [
		undefined,
		'',
		'https://kody.codes',
		'http://kody-pr-12.example-sub.workers.dev',
	]) {
		expect(() => readPreviewSeedOrigin(origin)).toThrow(
			'Production is never allowed',
		)
	}
})
