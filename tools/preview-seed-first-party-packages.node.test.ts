import { expect, test } from 'vitest'
import {
	installPreviewFirstPartyPackages,
	previewFirstPartyPackages,
	readPreviewSeedOrigin,
	scopePreviewFirstPartyFiles,
} from './preview-seed-first-party-packages.ts'

test('previewFirstPartyPackages covers all first-party integration packages without duplicates', () => {
	const unique = new Set(previewFirstPartyPackages)
	expect(unique.size).toBe(previewFirstPartyPackages.length)
	for (const name of previewFirstPartyPackages) {
		expect(name).toMatch(/^[a-z0-9][a-z0-9-]*$/)
	}
	for (const required of [
		'cloudflare',
		'github',
		'stripe',
		'notion',
		'postmark',
		'jira',
		'telegram',
		'dropbox',
		'doppler',
		'slack',
		'linear',
		'sentry',
		'resend',
		'discord',
		'vercel',
		'fly',
		'x',
	]) {
		expect(
			unique.has(required as (typeof previewFirstPartyPackages)[number]),
		).toBe(true)
	}
})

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

test('installPreviewFirstPartyPackages saves new and existing packages and reports all failures together', async () => {
	const savedCalls: Array<Record<string, unknown>> = []
	await installPreviewFirstPartyPackages({
		packages: ['slack', 'linear'],
		scope: 'user-me',
		existingPackages: [{ package_id: 'pkg-existing', name: '@user-me/linear' }],
		readPackageCheckout: (name) => ({
			commit: 'abcdef1234567890',
			files: [
				{
					path: 'package.json',
					content: Buffer.from(`{ "name": "@kody/${name}" }\n`),
				},
			],
		}),
		savePackage: async (args) => {
			savedCalls.push(args)
			return { package_id: 'pkg-saved' }
		},
	})
	expect(savedCalls).toHaveLength(2)
	expect(savedCalls[0]).not.toHaveProperty('package_id')
	expect(savedCalls[1]).toMatchObject({
		package_id: 'pkg-existing',
		confirm_destructive_overwrite: true,
	})

	await expect(
		installPreviewFirstPartyPackages({
			packages: ['slack', 'linear', 'x'],
			scope: 'user-me',
			existingPackages: [],
			readPackageCheckout: (name) => ({
				commit: 'abcdef1234567890',
				files: [
					{
						path: 'package.json',
						content: Buffer.from(`{ "name": "@kody/${name}" }\n`),
					},
				],
			}),
			savePackage: async (args) => {
				const files = args.files as Array<{ content: string }>
				if (files[0]?.content.includes('@user-me/linear')) {
					throw new Error('missing credential slot')
				}
				if (files[0]?.content.includes('@user-me/x')) {
					return null
				}
				return { package_id: 'pkg-ok' }
			},
		}),
	).rejects.toThrow(
		/Failed to save 2 of 3 first-party packages:[\s\S]*@user-me\/linear: missing credential slot[\s\S]*@user-me\/x: packageSave for @user-me\/x did not finish/,
	)
})
