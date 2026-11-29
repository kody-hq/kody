import { expect, test } from 'vitest'
import { detectForkUpstreamUpdatedSubscriptionCodemod as codemod } from './0021-detect-fork-upstream-updated-subscription.ts'

function manifest(subscriptions?: unknown) {
	return `${JSON.stringify(
		{
			name: '@user/demo',
			kody: {
				description: 'Demo package for the fork topic detect codemod.',
				...(subscriptions === undefined ? {} : { subscriptions }),
			},
		},
		null,
		'\t',
	)}\n`
}

test('0021 reports a package that subscribes to the fork topic and never rewrites it', async () => {
	const files = {
		'package.json': manifest({
			'community.fork.upstream_updated': { handler: './src/on-fork.ts' },
			'follow.published': { handler: './src/on-follow.ts' },
		}),
		'src/on-fork.ts': 'export default () => ({ ok: true })\n',
	}
	const findings = await codemod.detect(files)
	expect(findings).toEqual([
		{
			path: 'package.json',
			message: expect.stringContaining('follow.published'),
		},
	])
	const result = await codemod.transform(files)
	expect(result.changed).toBe(false)
	expect(result.changedPaths).toEqual([])
	expect(result.files).toEqual(files)
	expect(result.needsManual).toEqual(findings)
})

test('0021 is clean for packages that do not subscribe to the fork topic', async () => {
	for (const source of [
		manifest(),
		manifest({ 'follow.published': { handler: './src/on-follow.ts' } }),
		`${JSON.stringify({ name: '@user/demo' })}\n`,
	]) {
		expect(await codemod.detect({ 'package.json': source })).toEqual([])
	}
})

test('0021 asks for manual review when the manifest cannot be read', async () => {
	const cases: Array<Record<string, string>> = [
		{},
		{ 'package.json': '{ not json' },
		{ 'package.json': manifest(['community.fork.upstream_updated']) },
	]
	for (const files of cases) {
		const findings = await codemod.detect(files)
		expect(findings).toHaveLength(1)
		expect(findings[0]?.message).toContain('manually')
	}
})

test('0021 reads the nested manifest of a package that is not at the repo root', async () => {
	const subscribed = manifest({
		'community.fork.upstream_updated': { handler: './src/on-fork.ts' },
	})
	const context = {
		packageName: '@user/demo',
		manifestPath: 'apps/notes/package.json',
		sourceRoot: 'apps/notes',
	}
	const expected = (path: string) => [
		{ path, message: expect.stringContaining('follow.published') },
	]
	// Keyed from the repo root: the root manifest has no subscription.
	expect(
		await codemod.detect(
			{ 'package.json': manifest(), 'apps/notes/package.json': subscribed },
			context,
		),
	).toEqual(expected('apps/notes/package.json'))
	// Keyed from the package's source root.
	expect(await codemod.detect({ 'package.json': subscribed }, context)).toEqual(
		expected('package.json'),
	)
	// A subscribed root manifest does not count against a clean nested package.
	expect(
		await codemod.detect(
			{ 'package.json': subscribed, 'apps/notes/package.json': manifest() },
			context,
		),
	).toEqual([])
})
