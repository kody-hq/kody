import { expect, test } from 'vitest'
import {
	rewriteGlobalObjectFetchReads,
	sourceReadsFetchThroughGlobalObject,
} from './rewrite-local-execute-secret-fetch.ts'

const rewrite = (source: string) => rewriteGlobalObjectFetchReads(source, 'F')

test('rewrites global fetch reads while preserving local aliases and other uses', async () => {
	for (const [source, expected] of [
		// reads of fetch through the global object use the replacement
		[`await globalThis.fetch(url)`, `await F(url)`],
		[`const f = self.fetch`, `const f = F`],
		[`globalThis['fetch'](url)`, `F(url)`],
		[
			`new Sdk({ fetch: globalThis.fetch.bind(globalThis) })`,
			`new Sdk({ fetch: F.bind(globalThis) })`,
		],
		[
			`new Sdk({ fetch: globalThis.fetch, self: 1 })`,
			`new Sdk({ fetch: F, self: 1 })`,
		],
		[
			`const s = self; globalThis.fetch(url); s.fetch(url)`,
			`const s = self; F(url); s.fetch(url)`,
		],
		// a global object also used as a value is still read as the global object
		[
			`const g = globalThis; globalThis.fetch(url); g.fetch(url)`,
			`const g = globalThis; F(url); g.fetch(url)`,
		],
		[
			`if ('document' in self) self.fetch(url, { self })`,
			`if ('document' in self) F(url, { self })`,
		],
		// a name is the global object only outside the scopes that declare it
		[
			`function run(self) { return self.fetch(url) }\nexport const a = () => self.fetch(url)`,
			`function run(self) { return self.fetch(url) }\nexport const a = () => F(url)`,
		],
		[
			`export const a = () => { var self = this; return self.fetch(url) }\nself.fetch(url)`,
			`export const a = () => { var self = this; return self.fetch(url) }\nF(url)`,
		],
		[`(globalThis).fetch(url)`, `F(url)`],
	] as const) {
		expect.soft(await rewrite(source), source).toBe(expected)
	}
})

test('optional reads of fetch through the global object use the replacement', async () => {
	expect(await rewrite(`globalThis?.fetch(url)`)).toBe(`F(url)`)
	expect(await rewrite(`self?.fetch?.(url)`)).toBe(`F?.(url)`)
	expect(await rewrite(`globalThis?.['fetch'](url)`)).toBe(`F(url)`)
	expect(await rewrite(`globalThis?.fetch(a); globalThis.fetch(b)`)).toBe(
		`F(a); F(b)`,
	)
	expect(await sourceReadsFetchThroughGlobalObject(`self?.fetch(url)`)).toBe(
		true,
	)
})

test('writes, aliases and local bindings are left alone', async () => {
	for (const source of [
		`globalThis.fetch = polyfill`,
		`({ fetch: globalThis.fetch } = polyfill)`,
		`[globalThis.fetch] = [polyfill]`,
		`for (globalThis.fetch of fetchers) {}`,
		`for (globalThis.fetch in fetchers) {}`,
		`globalThis.fetch ||= polyfill`,
		`delete globalThis.fetch`,
		`const g = globalThis; g.fetch(url)`,
		`function run(self) { return self.fetch(url) }`,
		`const self = makeClient(); self.fetch(url)`,
		`client.self.fetch(url)`,
		`globalThis.fetcher(url)`,
		`this is not ( valid js globalThis.fetch`,
	]) {
		expect(await rewrite(source)).toBe(source)
	}
})

test('a read is still found where the module also uses the global object as a value', async () => {
	// One package's alias in an inlined bundle must not hide another's read.
	const source = `const shared = globalThis\nshared.fetch(a)\nglobalThis.fetch(b)`
	expect(await rewrite(source)).toBe(
		`const shared = globalThis\nshared.fetch(a)\nF(b)`,
	)
	expect(await sourceReadsFetchThroughGlobalObject(source)).toBe(true)
	expect(
		await sourceReadsFetchThroughGlobalObject(`const shared = globalThis`),
	).toBe(false)
	expect(
		await sourceReadsFetchThroughGlobalObject(`globalThis.fetch = polyfill`),
	).toBe(false)
})
