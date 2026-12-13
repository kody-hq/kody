import { expect, test } from 'vitest'
import { scanModulesForGlobalObjectFetch } from './listed-package-fetch-binding-scan.ts'

async function scan(source: string) {
	return await scanModulesForGlobalObjectFetch({ 'bundle.js': source })
}

const clean = {
	globalReads: false,
	notParsed: false,
	unboundShapes: [],
	unresolvedShapes: [],
	undefinedGlobalReads: 0,
}

test('distinguishes global fetch reads from local bindings and non-fetch uses', async () => {
	for (const [source, expected] of [
		// reports reads of fetch through the global object that the on-load bind covers
		[
			`export const a = () => globalThis.fetch(url)`,
			{ ...clean, globalReads: true },
		],
		[`export const a = () => self.fetch(url)`, { ...clean, globalReads: true }],
		[
			`const f = globalThis.fetch.bind(globalThis); export const a = () => f(url)`,
			{ ...clean, globalReads: true },
		],
		[`globalThis.fetch = polyfill; export const a = () => fetch(url)`, clean],
		[
			`
			const g = typeof globalThis !== 'undefined' ? globalThis : self
			const timers = { set: g.setTimeout }
			export function create(deps, options, client) {
				return (deps.fetch ?? options.fetch ?? client.fetch ?? fetch)(url)
			}
			export class Router { handle(r) { return this.fetch(r) } }
		`,
			clean,
		],
		[
			`
			export function a(self) { return self.fetch(url) }
			export class Client {
				run() { const self = this; return () => self.fetch(url) }
			}
			register(globalThis)
			export const b = (deps) => deps.fetch(url)
		`,
			clean,
		],
		[
			`
			function first() { const e = globalThis; return e.setTimeout }
			export function second(e) { return e.fetch(url) }
		`,
			clean,
		],
		[
			`
			const key = '__state'
			const marker = Symbol.for('marker')
			const seen = globalThis[marker]
			const state =
				globalThis[key] ?? globalThis[Symbol.for('state')] ?? globalThis['__kv_' + id]
			export const a = () => fetch(url, state)
		`,
			clean,
		],
		[
			`export const a = (k) => window.fetch(url, window[k])`,
			{ ...clean, undefinedGlobalReads: 1 },
		],
		[
			`export const a = () => globalThis.fetch(url) }}} (`,
			{ ...clean, globalReads: true, notParsed: true },
		],
	] as const) {
		expect.soft(await scan(source), source).toEqual(expected)
	}
})

test.each([
	[`const g = globalThis; export const a = () => g.fetch(url)`, 'g'],
	[
		`var root = typeof self == 'object' && self || Function('return this')();
		 export const a = () => root.fetch(url)`,
		'root',
	],
	[
		`function getGlobal() { return globalThis }
		 export const a = () => getGlobal().fetch(url)`,
		'getGlobal',
	],
	[
		`const env = { root: self }
		 export const a = () => env.root.fetch(url)`,
		'root',
	],
	[
		`const env = { root: globalThis }; const { root } = env
		 export const a = () => root.fetch(url)`,
		'root',
	],
	[
		`const a = { load(scope) { return scope.fetch(url) } }
		 const b = { load(other) { return other.size } }
		 a.load(globalThis)`,
		'scope',
	],
	[
		`function run(scope) { return scope.fetch(url) }
		 export const a = run.bind(null, globalThis)`,
		'scope',
	],
	[
		`function getGlobal() { return globalThis }
		 const alias = getGlobal
		 export const a = () => alias().fetch(url)`,
		'alias',
	],
	[
		`function run(scope) { return scope.fetch(url) }
		 const alias = run
		 alias(globalThis)`,
		'scope',
	],
	[`(function (scope) { scope.fetch(url) })(globalThis)`, 'scope'],
	[`const { fetch: f } = globalThis; export const a = () => f(url)`, 'fetch'],
	[
		`export const a = () => Reflect.get(globalThis, 'fetch')(url)`,
		'Reflect.get',
	],
])(
	'reports a read the on-load bind does not cover: %s',
	async (source, token) => {
		const scanned = await scan(source)
		expect(scanned.unboundShapes.join('\n')).toContain(token)
		expect(scanned.unboundShapes.join('\n')).toContain('fetch')
		expect(scanned.unresolvedShapes).toEqual([])
	},
)

test.each([
	[
		`const scope = wrap(globalThis); export const a = () => scope.fetch(url)`,
		'scope',
	],
	[
		`export const all = [globalThis]; export const a = (deps) => deps.fetch(url)`,
		'deps',
	],
	[`export const a = (name) => globalThis[name](url) // fetch`, 'computed'],
	[
		`function run() { return this.fetch(url) }
		 export const a = () => run.call(globalThis) `,
		'this.fetch',
	],
	[
		`import { outside } from './outside.js'
		 function local(scope) { return scope.size }
		 let pick = local
		 pick = outside
		 const scope = pick(globalThis)
		 export const a = () => scope.fetch(url)`,
		'scope',
	],
	[
		`export function a() { let scope = this; scope = wrap(globalThis); return scope.fetch(url) }`,
		'scope',
	],
	[
		`function run() { const scope = this; return scope.fetch(url) }
		 export const a = () => run.call(globalThis) `,
		'this.fetch',
	],
])(
	'keeps a read it cannot resolve in the upper bound: %s',
	async (source, token) => {
		const scanned = await scan(source)
		expect(scanned.unresolvedShapes.join('\n')).toContain(token)
		expect(scanned.unboundShapes).toEqual([])
	},
)

test('a global object passed to a function in the module is followed into it', async () => {
	const scanned = await scan(`
		const helpers = { load(scope, url) { return scope.fetch(url) } }
		export const a = () => helpers.load(globalThis, url)
	`)
	expect(scanned.unboundShapes.join('\n')).toContain('scope')
	expect(scanned.unboundShapes.join('\n')).toContain('fetch')
	expect(scanned.unresolvedShapes).toEqual([])
})
