import { expect, test } from 'vitest'
import { rewriteTransferRelease } from './renamed-release.ts'

test('verifies real emitters without parsing generated bundles and refuses retained topics in them', async () => {
	const dist = 'dist/dashboard.js'
	const hashChunk = 'dashboard-CWGAZK3J.js'
	const emitter = 'handlers.handleUpdate.js'
	const largeBundle =
		'0;'.repeat(70_000) + "const events = ['click']; console.log(events[0]);"
	const input = {
		files: {
			'package.json': JSON.stringify({
				name: '@source/demo',
				version: '0.0.1',
				kody: {
					id: 'demo',
					description: 'Fixture package',
					emits: { '@source/demo.updated': { description: 'Update' } },
				},
			}),
			[emitter]: `import { events } from 'kody:runtime'
events.dispatch({ topic: '@source/demo.updated' })`,
			[dist]: largeBundle,
			[hashChunk]: largeBundle,
		},
		manifestPath: 'package.json',
		targetName: '@target/demo',
		fromSlug: 'source',
		toSlug: 'target',
		renames: new Map(),
		requiredEmittedTopics: ['@target/demo.updated'],
	}
	const result = await rewriteTransferRelease(input)
	expect(result.files[dist]).toBe(largeBundle)
	expect(result.files[hashChunk]).toBe(largeBundle)
	expect(result.files[emitter]).toContain('@target/demo.updated')
	await expect(
		rewriteTransferRelease({
			...input,
			files: {
				...input.files,
				[dist]: `const topic = '\\x40source/demo.updated'`,
			},
		}),
	).rejects.toThrow('contains a repointed dispatch topic')
	await expect(
		rewriteTransferRelease({
			...input,
			files: {
				...input.files,
				[dist]: `import { events as e } from 'kody:runtime'
e.dispatch({ topic: '@source/' + 'demo.updated' })`,
			},
		}),
	).rejects.toThrow('may dispatch an unverifiable topic')
})
