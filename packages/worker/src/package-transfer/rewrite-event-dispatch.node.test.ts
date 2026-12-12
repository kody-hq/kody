import { expect, test } from 'vitest'
import { rewriteTransferRelease } from './renamed-release.ts'
import { collectEventDispatchEdits } from './rewrite-event-dispatch.ts'

test('verifies and rewrites normalized, guarded dispatches only within the emitter source root', async () => {
	const emit = `import { events } from 'kody:runtime'
export function publish(payload) {
	if (events) {
		events.dispatch({ topic: '@before/demo.updated', payload: payload.events })
		events.dispatch({ topic: '  @before/demo.updated  ', payload })
	}
}
`
	const manifestPath = 'packages/demo/package.json'
	const emitterPath = 'packages/demo/emit.js'
	const siblingPath = 'packages/demo-other/emit.js'
	const release = {
		files: {
			[manifestPath]: JSON.stringify({
				name: '@before/demo',
				version: '0.0.1',
				kody: {
					id: 'demo',
					description: 'Fixture package',
					emits: { '@before/demo.updated': { description: 'Update' } },
				},
			}),
			[emitterPath]: emit,
			[siblingPath]: emit,
			'packages/demo-other/config.js': 'not valid JavaScript.',
		},
		manifestPath,
		sourceRoot: 'packages/demo/',
		targetName: '@after/demo',
		fromSlug: 'before',
		toSlug: 'after',
		renames: new Map<string, string>(),
		requiredEmittedTopics: ['@after/demo.updated'],
	}
	const rewritten = await rewriteTransferRelease(release)
	expect(rewritten.edits).toEqual([manifestPath, emitterPath])
	expect(rewritten.files[emitterPath]).toBe(
		emit.replaceAll(/' *@before\/demo\.updated *'/gu, '"@after/demo.updated"'),
	)
	expect(rewritten.files[siblingPath]).toBe(emit)
	await expect(
		rewriteTransferRelease({
			...release,
			files: { ...release.files, [emitterPath]: '' },
		}),
	).rejects.toThrow('Could not verify dispatch')
	await expect(
		rewriteTransferRelease({
			...release,
			files: {
				...release.files,
				[emitterPath]: emit + '\nconst alias = events\n',
			},
		}),
	).rejects.toThrow('Could not verify dispatch')
})

test('dispatch verification allows type-only namespace imports but refuses runtime namespace imports', async () => {
	const check = (typeOnly: string) =>
		collectEventDispatchEdits(
			`import ${typeOnly}* as Runtime from 'kody:runtime'
import { events } from 'kody:runtime'
events.dispatch({ topic: '@before/demo.updated' })`,
			'emit.ts',
			new Map([['@before/demo.updated', '@after/demo.updated']]),
			new Set(),
		)
	await expect(check('type ')).resolves.toEqual([
		expect.objectContaining({ topic: '@after/demo.updated' }),
	])
	await expect(check('')).rejects.toThrow('Could not verify dispatch')
})

test('dispatch verification distinguishes payload keys from shorthand and computed references', async () => {
	const check = (payload: string) =>
		collectEventDispatchEdits(
			`import { events } from 'kody:runtime'
events.dispatch({ topic: '@before/demo.updated', payload: { ${payload} } })`,
			'emit.js',
			new Map([['@before/demo.updated', '@after/demo.updated']]),
			new Set(),
		)
	await expect(check('events: [], events() {}')).resolves.toEqual([
		expect.objectContaining({ topic: '@after/demo.updated' }),
	])
	await expect(check('events')).rejects.toThrow('Could not verify dispatch')
	await expect(check('[events]: []')).rejects.toThrow(
		'Could not verify dispatch',
	)
	await expect(check('events: events')).rejects.toThrow(
		'Could not verify dispatch',
	)
})

test('dispatch verification permits erased references but not runtime aliases', async () => {
	const check = (alias: string) =>
		collectEventDispatchEdits(
			`import { events } from 'kody:runtime'
type Dispatch = typeof events.dispatch
const dispatch = events.dispatch({ topic: '@before/demo.updated' }) as Dispatch
${alias}`,
			'emit.ts',
			new Map([['@before/demo.updated', '@after/demo.updated']]),
			new Set(),
		)
	await expect(check('')).resolves.toEqual([
		expect.objectContaining({ topic: '@after/demo.updated' }),
	])
	await expect(check('const alias = events as typeof events')).rejects.toThrow(
		'Could not verify dispatch',
	)
})

test('dispatch verification refuses oversized source and dense syntax', async () => {
	const check = (source: string) =>
		collectEventDispatchEdits(source, 'emit.ts', new Map(), new Set())
	await expect(check('!'.repeat(128 * 1024 + 1))).rejects.toThrow(
		'128 Ki code unit scan limit',
	)
	await expect(check('0;'.repeat(10_001))).rejects.toThrow(
		'20,000 syntax node scan limit',
	)
})
