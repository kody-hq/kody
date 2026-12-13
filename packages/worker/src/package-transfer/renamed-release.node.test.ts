import { expect, test } from 'vitest'
import { rewriteTransferRelease } from './renamed-release.ts'

test('verifies real emitters without parsing generated bundles and refuses retained topics in them', async () => {
	const dist = 'dist/dashboard.js'
	const hashChunk = 'dashboard-CWGAZK3J.js'
	const emitter = 'handlers.handleUpdate.js'
	const harnessFiles = {
		'vite.config.ts': 'const external = ["kody:runtime"];',
		'types/kody-runtime.d.ts': 'declare module "kody:runtime" {}',
		'types/dashboard/kody-runtime.d.ts': 'declare module "kody:runtime" {}',
		'test/dashboard/harness/hooks.mjs': 'const specifier = "kody:runtime";',
		'test/unit/app.test.ts': 'vi.mock("kody:runtime");',
		'test/unit/email-capability.test.ts': 'vi.mock("kody:runtime");',
		'test/unit/inspection.test.ts': 'vi.mock("kody:runtime");',
		'src/ambient.ts': 'declare module "kody:runtime" {}',
	}
	const largeBundle =
		'import { packageStorage as events } from "kody:runtime";' +
		'const helper = require("kody:runtime").packageStorage; helper.events;' +
		'import * as rt from "kody:runtime"; rt.packageStorage; helper.rt.events;' +
		'const { packageStorage: storage } = await import(`kody:runtime`); storage.events;' +
		'0;'.repeat(70_000) +
		'console.log(events[0]);'
	const input = {
		files: {
			...harnessFiles,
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
	expect(result.files).toMatchObject(harnessFiles)
	await expect(
		rewriteTransferRelease({
			...input,
			files: {
				...input.files,
				'src/loader.ts': 'await import("kody:runtime")',
			},
		}),
	).rejects.toThrow('Could not verify dispatch')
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
	for (const bundle of [
		'import * as rt from "kody:runtime"; rt.events;',
		'import rt from "kody:runtime"; rt?.["events"];',
		'import { default as rt } from "kody:runtime"; rt.events;',
		'const rt = await import("kody:runtime"); rt.events;',
		'const rt = await import(`kody:runtime`); rt.events.dispatch({ topic: "@source/" + "demo.updated" });',
		'const {events: e} = await import("kody:runtime"); e.dispatch({ topic: "@source/" + "demo.updated" });',
		'const {packageStorage, "events": e} = require(`kody:runtime`); e.dispatch({ topic: "@source/" + "demo.updated" });',
		'(await import("kody:runtime")).events;',
		'import("kody:runtime").then((rt) => rt.events);',
		'const rt = require("kody:runtime"); rt["events"];',
		'require("kody:runtime").events;',
	]) {
		await expect(
			rewriteTransferRelease({
				...input,
				files: { ...input.files, [dist]: bundle },
			}),
		).rejects.toThrow('may dispatch an unverifiable topic')
	}
})
