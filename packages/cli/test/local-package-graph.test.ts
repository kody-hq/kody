import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
	createPackageBindingsLiteral,
	embedMergedBindingsInPrimaryShim,
	encodePathKey,
	fetchLocalPackageGraph,
	hasLiteralDynamicSavedPackageImports,
	hasSavedPackageImports,
	listSavedPackageImports,
	LocalPackageGraphError,
	localExecuteGatewayFetchShimModuleName,
	localPackageGraphPath,
	localPackageGraphPlatformIssueUrl,
	mergePackageGraphBindings,
	packageGraphInlineCodePreferImportsChars,
	packageRuntimeFacadeImportSpecifier,
	packageRuntimeModulePrefix,
	resolveLocalPackageGraph,
	resolvePackageRuntimeFacadeImportSpecifier,
	rewriteLocalModulesToPackageFacades,
	synthesizePackageGraphEntry,
} from '../src/local-package-graph.js'
import { mergePackageGraphs } from '../src/mock-local-deps.js'
import { localWorkerModuleNames } from '../src/local-runtime-source.js'

const goodToken = 'kody_tok_pkg'

test('listSavedPackageImports finds static and literal-dynamic kody:@ specifiers', async () => {
	assert.deepEqual(
		await listSavedPackageImports(`import skill from 'kody:@me/skills/get'`),
		['kody:@me/skills/get'],
	)
	assert.deepEqual(
		await listSavedPackageImports(
			`const m = await import("kody:@me/skills/get")`,
		),
		['kody:@me/skills/get'],
	)
	assert.deepEqual(
		await listSavedPackageImports(`
import { a } from 'kody:@a/pkg/one'
import b from "kody:@b/pkg/two"
export default async () => {
  const c = await import('kody:@a/pkg/one')
  return c
}`),
		['kody:@a/pkg/one', 'kody:@b/pkg/two'],
	)
	assert.equal(
		await hasSavedPackageImports(`import { kody } from 'kody:runtime'`),
		false,
	)
	assert.equal(
		await hasLiteralDynamicSavedPackageImports(`import x from 'kody:@me/p/e'`),
		false,
	)
	assert.equal(
		await hasLiteralDynamicSavedPackageImports(`await import('kody:@me/p/e')`),
		true,
	)
})

test('listSavedPackageImports ignores kody:@ specifiers inside strings and comments', async () => {
	assert.deepEqual(
		await listSavedPackageImports(`
import post from 'kody:@kentcdodds/discord/post-message'
const hint = "import scan from 'kody:@kentcdodds/gift-cliff-ops/scan'"
const hint2 = 'from "kody:@kentcdodds/gift-cliff-ops/settings"'
// import dead from 'kody:@dead/pkg/x'
/* import block from 'kody:@dead/pkg/y' */
/**
 * importPattern: from 'kody:@kentcdodds/linkedin/<utility-name>'
 */
export default async () => post
`),
		['kody:@kentcdodds/discord/post-message'],
	)
	assert.equal(
		await hasLiteralDynamicSavedPackageImports(
			`const docs = "await import('kody:@me/p/e')"; export default async () => 1`,
		),
		false,
	)
})

test('fetchLocalPackageGraph rejects literal dynamic kody:@ imports before calling the API', async () => {
	const code = `const m = await import('kody:@me/skills/get')
export default async () => m`
	await assert.rejects(
		() =>
			fetchLocalPackageGraph({
				apiUrl: 'http://127.0.0.1:9',
				token: goodToken,
				code,
				fetchFn: async () => {
					throw new Error('should not fetch')
				},
			}),
		(error: unknown) => {
			assert.ok(error instanceof LocalPackageGraphError)
			assert.match(error.message, /literal dynamic import/)
			assert.match(error.message, /2808/)
			assert.equal(error.code, 'unsupported_dynamic_package_import')
			return true
		},
	)
})

test('fetchLocalPackageGraph posts even when there are no kody:@ imports to load the gateway-fetch shim', async () => {
	const code = `export default async function main() {
  return fetch('https://api.example.com', {
    headers: { authorization: 'Bearer {{secret:cloudflarePagesApiToken}}' },
  })
}`
	const requests: Array<{ url: string; body: unknown }> = []
	const result = await fetchLocalPackageGraph({
		apiUrl: 'https://api.kody.codes',
		token: goodToken,
		code,
		fetchFn: async (input, init) => {
			requests.push({
				url: String(input),
				body: init?.body ? JSON.parse(String(init.body)) : null,
			})
			return new Response(
				JSON.stringify({
					imports: [],
					warnings: [],
					modules: [
						{
							name: localExecuteGatewayFetchShimModuleName,
							esModule: 'export {}\n',
						},
					],
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		},
	})
	assert.equal(requests.length, 1)
	assert.match(requests[0]!.url, new RegExp(`${localPackageGraphPath}$`))
	// Zero imports still POSTs (for the shim) with an empty synthetic entry.
	assert.deepEqual(requests[0]!.body, {
		code: synthesizePackageGraphEntry([]),
		imports: [],
	})
	assert.deepEqual(result, {
		imports: [],
		modules: [
			{
				name: localExecuteGatewayFetchShimModuleName,
				esModule: 'export {}\n',
			},
		],
		packageBindings: {},
		packageIdsByImport: {},
	})
})

test('fetchLocalPackageGraph posts code + imports and returns embeddable modules', async () => {
	const code = `import { greet } from 'kody:@test/pkg/hello'
export default async function main(params) { return greet(params.name) }`
	const requests: Array<{
		url: string
		body: unknown
		authorization: string | null
	}> = []
	const result = await fetchLocalPackageGraph({
		apiUrl: 'https://api.kody.codes',
		token: goodToken,
		code,
		conversationId: 'conv-pkg',
		fetchFn: async (input, init) => {
			const url = String(input)
			const body = init?.body ? JSON.parse(String(init.body)) : null
			requests.push({
				url,
				body,
				authorization:
					(init?.headers as Record<string, string> | undefined)
						?.authorization ?? null,
			})
			assert.equal(init?.method, 'POST')
			return new Response(
				JSON.stringify({
					imports: ['kody:@test/pkg/hello'],
					modules: [
						{
							name: 'kody:@test/pkg/hello',
							esModule: 'export function greet(name) { return "hi " + name }\n',
						},
					],
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		},
	})
	assert.equal(requests.length, 1)
	assert.match(requests[0]!.url, new RegExp(`${localPackageGraphPath}$`))
	assert.equal(requests[0]!.authorization, `Bearer ${goodToken}`)
	// The request is built from the imports, not the entry source (kody#4067):
	// origin derives root aliases from posted `code`, so they must match.
	assert.deepEqual(requests[0]!.body, {
		code: synthesizePackageGraphEntry(['kody:@test/pkg/hello']),
		imports: ['kody:@test/pkg/hello'],
		conversationId: 'conv-pkg',
	})
	assert.deepEqual(result, {
		imports: ['kody:@test/pkg/hello'],
		modules: [
			{
				name: 'kody:@test/pkg/hello',
				esModule: 'export function greet(name) { return "hi " + name }\n',
			},
		],
		packageBindings: {},
		packageIdsByImport: {},
	})
})

test('synthesizePackageGraphEntry builds a tiny scannable stub', () => {
	assert.equal(
		synthesizePackageGraphEntry([]),
		'export default async function main() {}\n',
	)
	assert.equal(
		synthesizePackageGraphEntry([
			'kody:@b/pkg/x',
			'kody:@a/pkg/x',
			'kody:@b/pkg/x',
		]),
		`import "kody:@a/pkg/x"\nimport "kody:@b/pkg/x"\nexport default async function main() {}\n`,
	)
})

test('fetchLocalPackageGraph posts a synthetic entry for multi-megabyte bundles', async () => {
	const importLine = `import { greet } from 'kody:@test/pkg/hello'\n`
	const padding = 'x'.repeat(packageGraphInlineCodePreferImportsChars)
	const code = `${importLine}//${padding}\nexport default async function main(params) { return greet(params.name) }`
	assert.ok(code.length > packageGraphInlineCodePreferImportsChars)
	const requests: Array<{ body: unknown }> = []
	const result = await fetchLocalPackageGraph({
		apiUrl: 'https://api.kody.codes',
		token: goodToken,
		code,
		fetchFn: async (_input, init) => {
			requests.push({ body: init?.body ? JSON.parse(String(init.body)) : null })
			return new Response(
				JSON.stringify({
					imports: ['kody:@test/pkg/hello'],
					modules: [
						{
							name: 'kody:@test/pkg/hello',
							esModule: 'export function greet(name) { return "hi " + name }\n',
						},
					],
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		},
	})
	assert.equal(requests.length, 1)
	assert.deepEqual(requests[0]!.body, {
		code: synthesizePackageGraphEntry(['kody:@test/pkg/hello']),
		imports: ['kody:@test/pkg/hello'],
	})
	assert.ok(
		typeof (requests[0]!.body as { code: string }).code === 'string' &&
			(requests[0]!.body as { code: string }).code.length < 500,
	)
	assert.equal(result.modules[0]?.name, 'kody:@test/pkg/hello')
})

test('fetchLocalPackageGraph fails clearly when the platform endpoint is missing', async () => {
	const code = `import x from 'kody:@missing/pkg/export'\nexport default async () => x`
	await assert.rejects(
		() =>
			fetchLocalPackageGraph({
				apiUrl: 'https://api.kody.codes',
				token: goodToken,
				code,
				fetchFn: async () =>
					new Response(
						JSON.stringify({ error: { code: 'not_found', message: 'nope' } }),
						{
							status: 404,
							headers: { 'content-type': 'application/json' },
						},
					),
			}),
		(error: unknown) => {
			assert.ok(error instanceof LocalPackageGraphError)
			assert.equal(error.status, 404)
			assert.match(
				error.message,
				/will not silently fall back to cloud kody\.execute/,
			)
			assert.match(
				error.message,
				new RegExp(localPackageGraphPlatformIssueUrl.replace(/\./g, '\\.')),
			)
			assert.match(error.message, /kody:@missing\/pkg\/export/)
			return true
		},
	)
})

test('fetchLocalPackageGraph surfaces unresolved package errors from the API', async () => {
	const code = `import x from 'kody:@nope/pkg/export'\nexport default async () => x`
	await assert.rejects(
		() =>
			fetchLocalPackageGraph({
				apiUrl: 'https://api.kody.codes',
				token: goodToken,
				code,
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							error: {
								code: 'package_import_unresolved',
								message:
									'Could not resolve saved package import kody:@nope/pkg/export.',
							},
						}),
						{ status: 422, headers: { 'content-type': 'application/json' } },
					),
			}),
		/Could not resolve saved package import kody:@nope\/pkg\/export/,
	)
})

test('fetchLocalPackageGraph surfaces oversized code limit and actual size from the API', async () => {
	const code = `import x from 'kody:@a/pkg/one'\nexport default async () => x`
	const sizeMessage =
		'code is 5242881 UTF-8 bytes; the maximum is 5177344 (Open API JSON body limit minus wrapper headroom). Pass imports instead of inlining a large bundle.'
	await assert.rejects(
		() =>
			fetchLocalPackageGraph({
				apiUrl: 'https://api.kody.codes',
				token: goodToken,
				code,
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							error: {
								code: 'invalid_request',
								message: sizeMessage,
							},
						}),
						{ status: 400, headers: { 'content-type': 'application/json' } },
					),
			}),
		(error: unknown) => {
			assert.ok(error instanceof LocalPackageGraphError)
			assert.match(error.message, /code is 5242881 UTF-8 bytes/)
			assert.match(error.message, /the maximum is 5177344/)
			assert.doesNotMatch(error.message, /^Invalid parameters\.?$/)
			return true
		},
	)
})

test('fetchLocalPackageGraph lifts oversized size details buried under Invalid parameters', async () => {
	const code = `import x from 'kody:@a/pkg/one'\nexport default async () => x`
	const sizeMessage =
		'code is 5242881 UTF-8 bytes; the maximum is 5177344 (Open API JSON body limit minus wrapper headroom). Pass imports instead of inlining a large bundle.'
	await assert.rejects(
		() =>
			fetchLocalPackageGraph({
				apiUrl: 'https://api.kody.codes',
				token: goodToken,
				code,
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							error: {
								code: 'invalid_request',
								message: 'Invalid parameters.',
								details: {
									issues: [{ path: 'code', message: sizeMessage }],
								},
							},
						}),
						{ status: 400, headers: { 'content-type': 'application/json' } },
					),
			}),
		(error: unknown) => {
			assert.ok(error instanceof LocalPackageGraphError)
			assert.match(error.message, /code is 5242881 UTF-8 bytes/)
			assert.match(error.message, /the maximum is 5177344/)
			assert.doesNotMatch(error.message, /^Invalid parameters\.?$/)
			return true
		},
	)
})

test('fetchLocalPackageGraph preserves actionable EC hop lease rejection errors on 401', async () => {
	const code = `import x from 'kody:@a/pkg/one'\nexport default async () => x`
	await assert.rejects(
		() =>
			fetchLocalPackageGraph({
				apiUrl: 'http://127.0.0.1:9',
				token: goodToken,
				code,
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							error: {
								code: 'execution_context_lease_invalid',
								message:
									'This run lease has ended on the execution context session, so it can no longer call Kody (lease_ended).',
							},
						}),
						{
							status: 401,
							headers: { 'content-type': 'application/json' },
						},
					),
			}),
		(error: unknown) => {
			assert.ok(error instanceof LocalPackageGraphError)
			assert.equal(error.status, 401)
			assert.equal(error.code, 'execution_context_lease_invalid')
			assert.match(error.message, /lease_ended/)
			assert.doesNotMatch(error.message, /kody login/)
			assert.doesNotMatch(error.message, /API token/)
			return true
		},
	)
})

test('fetchLocalPackageGraph rejects incomplete module lists', async () => {
	const code = `import x from 'kody:@a/pkg/one'\nexport default async () => x`
	await assert.rejects(
		() =>
			fetchLocalPackageGraph({
				apiUrl: 'https://api.kody.codes',
				token: goodToken,
				code,
				fetchFn: async () =>
					new Response(
						JSON.stringify({
							modules: [{ name: 'other', esModule: 'export {}' }],
						}),
						{
							status: 200,
							headers: { 'content-type': 'application/json' },
						},
					),
			}),
		(error: unknown) => {
			assert.ok(error instanceof LocalPackageGraphError)
			assert.equal(error.code, 'incomplete_package_graph')
			assert.deepEqual(error.details, { missing: ['kody:@a/pkg/one'] })
			assert.match(error.message, /omitted modules for kody:@a\/pkg\/one/)
			assert.match(error.message, /never ran/)
			assert.match(error.message, /not an auth problem/)
			return true
		},
	)
})

test('resolveLocalPackageGraph uses depResolve client for mock → prod package-graph', async () => {
	const code = `import x from 'kody:@a/pkg/one'\nexport default async () => x`
	const urls: Array<string> = []
	const result = await resolveLocalPackageGraph({
		code,
		apiUrl: 'http://127.0.0.1:9',
		token: 'kody_mock_session',
		depResolve: {
			apiUrl: 'https://api.kody.codes',
			token: goodToken,
			fetchFn: async (input) => {
				urls.push(String(input))
				return new Response(
					JSON.stringify({
						imports: ['kody:@a/pkg/one'],
						modules: [
							{
								name: 'kody:@a/pkg/one',
								esModule: 'export default 1\n',
							},
						],
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } },
				)
			},
		},
	})
	assert.equal(urls.length, 1)
	assert.match(urls[0]!, /api\.kody\.codes/)
	assert.equal(result.modules[0]?.name, 'kody:@a/pkg/one')
})

test('resolveLocalPackageGraph refuses mock deps without depResolve auth', async () => {
	const code = `import x from 'kody:@a/pkg/one'\nexport default async () => x`
	await assert.rejects(
		() =>
			resolveLocalPackageGraph({
				code,
				apiUrl: 'http://127.0.0.1:9',
				token: 'kody_mock_session',
				fetchFn: async () => {
					throw new Error('should not fetch mock package-graph')
				},
			}),
		(error: unknown) => {
			assert.ok(error instanceof LocalPackageGraphError)
			assert.equal(error.code, 'mock_package_deps_need_auth')
			assert.match(error.message, /KODY_API_TOKEN/)
			return true
		},
	)
})

test('resolveLocalPackageGraph still hits prod package-graph with zero imports (gateway shim)', async () => {
	const code = `export default async () => ({ ok: true })`
	let called = false
	const result = await resolveLocalPackageGraph({
		code,
		apiUrl: 'https://api.kody.codes',
		token: goodToken,
		fetchFn: async () => {
			called = true
			return new Response(
				JSON.stringify({
					imports: [],
					modules: [
						{
							name: localExecuteGatewayFetchShimModuleName,
							esModule: 'export {}\n',
						},
					],
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		},
	})
	assert.equal(called, true)
	assert.equal(result.modules[0]?.name, localExecuteGatewayFetchShimModuleName)
})

test('parsePackageGraphBody keeps packageBindings and packageIdsByImport', async () => {
	const graph = await fetchLocalPackageGraph({
		apiUrl: 'https://api.kody.codes',
		token: goodToken,
		code: `import x from 'kody:@someone/pkg/export'\nexport default async () => x`,
		fetchFn: async () =>
			new Response(
				JSON.stringify({
					imports: ['kody:@someone/pkg/export'],
					modules: [
						{
							name: 'kody:@someone/pkg/export',
							esModule: 'export default 1\n',
						},
					],
					packageBindings: { 'pkg-uuid': 'kpb1.binding.sig' },
					packageIdsByImport: {
						'kody:@someone/pkg/export': 'pkg-uuid',
					},
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			),
	})
	assert.deepEqual(graph.packageBindings, { 'pkg-uuid': 'kpb1.binding.sig' })
	assert.deepEqual(graph.packageIdsByImport, {
		'kody:@someone/pkg/export': 'pkg-uuid',
	})
})

test('mergePackageGraphs preserves published packageBindings and packageIdsByImport', () => {
	const merged = mergePackageGraphs(
		[
			{
				name: 'kody:@someone/pkg/export',
				esModule: 'export default "local"\n',
			},
		],
		{
			modules: [
				{
					name: 'kody:@someone/pkg/export',
					esModule: 'export default "published"\n',
				},
				{
					name: `${packageRuntimeModulePrefix}/${encodePathKey('pkg-uuid')}.js`,
					esModule: 'export const createAuthenticatedFetch = null\n',
				},
			],
			imports: ['kody:@someone/pkg/export'],
			packageBindings: { 'pkg-uuid': 'kpb1.binding.sig' },
			packageIdsByImport: {
				'kody:@someone/pkg/export': 'pkg-uuid',
			},
		},
	)
	assert.equal(
		merged.modules.find((module) => module.name === 'kody:@someone/pkg/export')
			?.esModule,
		'export default "local"\n',
	)
	assert.deepEqual(merged.packageBindings, { 'pkg-uuid': 'kpb1.binding.sig' })
	assert.deepEqual(merged.packageIdsByImport, {
		'kody:@someone/pkg/export': 'pkg-uuid',
	})
})

test('rewriteLocalModulesToPackageFacades points flat runtime alias at the bound facade', async () => {
	const packageId = 'pkg-uuid'
	const facadePath = `${packageRuntimeModulePrefix}/${encodePathKey(packageId)}.js`
	const flat = localWorkerModuleNames.runtimeFlatAlias
	const graph = await rewriteLocalModulesToPackageFacades({
		modules: [
			{
				name: 'kody:@someone/pkg/export',
				esModule: `import { createAuthenticatedFetch } from '/${flat}'\nexport default createAuthenticatedFetch\n`,
			},
			{
				name: facadePath,
				esModule: 'export async function createAuthenticatedFetch() {}\n',
			},
		],
		imports: ['kody:@someone/pkg/export'],
		packageBindings: { [packageId]: 'kpb1.binding.sig' },
		packageIdsByImport: {
			'kody:@someone/pkg/export': packageId,
		},
	})
	const local = graph.modules.find(
		(module) => module.name === 'kody:@someone/pkg/export',
	)
	assert.ok(local)
	assert.match(
		local.esModule!,
		new RegExp(
			packageRuntimeFacadeImportSpecifier(packageId).replace(
				/[.*+?^${}()|[\]\\]/g,
				'\\$&',
			),
		),
	)
	assert.doesNotMatch(local.esModule!, new RegExp(flat.replace(/\./g, '\\.')))
})

test('resolveLocalPackageGraph probes local package names for bindings without changing module resolution', async () => {
	const root = mkdtempSync(join(tmpdir(), 'kody-binding-probe-'))
	try {
		mkdirSync(join(root, 'src'), { recursive: true })
		writeFileSync(
			join(root, 'package.json'),
			JSON.stringify({
				name: '@someone/pkg',
				type: 'module',
				exports: { './export': './src/export.ts' },
				kody: { id: 'pkg' },
			}),
		)
		writeFileSync(
			join(root, 'src/export.ts'),
			`import { suffix } from 'kody:@someone/dep/util'\nexport const value = 'local' + suffix\n`,
		)
		const requests: Array<Array<string>> = []
		const packageId = 'pkg-uuid'
		const facadePath = `${packageRuntimeModulePrefix}/${encodePathKey(packageId)}.js`
		const graph = await resolveLocalPackageGraph({
			apiUrl: 'https://api.kody.codes',
			token: goodToken,
			packageRoot: root,
			code: `import { value } from 'kody:@someone/pkg/export'\nexport default async () => value\n`,
			fetchFn: async (_input, init) => {
				const body = init?.body ? JSON.parse(String(init.body)) : {}
				const posted = Array.isArray(body.imports) ? body.imports : []
				requests.push(posted)
				if (posted.length === 1 && posted[0] === 'kody:@someone/dep/util') {
					return new Response(
						JSON.stringify({
							imports: posted,
							modules: [
								{
									name: localExecuteGatewayFetchShimModuleName,
									esModule: 'export {}\n',
								},
								{
									name: 'kody:@someone/dep/util',
									esModule: "export const suffix = '!pub'\n",
								},
							],
							packageBindings: { 'dep-uuid': 'kpb1.dep.sig' },
							packageIdsByImport: {
								'kody:@someone/dep/util': 'dep-uuid',
							},
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } },
					)
				}
				if (posted.includes('kody:@someone/pkg/export')) {
					return new Response(
						JSON.stringify({
							imports: posted,
							modules: [
								{
									name: localExecuteGatewayFetchShimModuleName,
									esModule: 'export {}\n',
								},
								{
									name: 'kody:@someone/pkg/export',
									esModule: 'export const value = "published-stale"\n',
								},
								{
									name: facadePath,
									esModule:
										'export async function createAuthenticatedFetch() {}\n',
								},
							],
							packageBindings: { [packageId]: 'kpb1.pkg.sig' },
							packageIdsByImport: {
								'kody:@someone/pkg/export': packageId,
							},
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } },
					)
				}
				return new Response(
					JSON.stringify({
						error: {
							code: 'package_import_unpublished',
							message: `unexpected imports ${JSON.stringify(posted)}`,
						},
					}),
					{ status: 400, headers: { 'content-type': 'application/json' } },
				)
			},
		})
		assert.deepEqual(requests[0], ['kody:@someone/dep/util'])
		assert.ok(
			requests.some((posted) => posted.includes('kody:@someone/pkg/export')),
		)
		assert.equal(
			graph.modules
				.find((module) => module.name === 'kody:@someone/pkg/export')
				?.esModule?.includes('local'),
			true,
		)
		assert.deepEqual(graph.packageBindings, {
			'dep-uuid': 'kpb1.dep.sig',
			[packageId]: 'kpb1.pkg.sig',
		})
		assert.equal(
			graph.packageIdsByImport?.['kody:@someone/pkg/export'],
			packageId,
		)
		assert.ok(graph.modules.some((module) => module.name === facadePath))
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
})

test('mergePackageGraphBindings keeps the primary shim and merges facade bindings', () => {
	const baseShim =
		'const __kodyPackageBindings = {\n\t__proto__: null,\n\t"dep-uuid": "kpb1.dep.sig",\n};\nexport {}\n'
	const probeShim =
		'const __kodyPackageBindings = {\n\t__proto__: null,\n\t"pkg-uuid": "kpb1.pkg.sig",\n};\nexport {}\n'
	const facadePath = `${packageRuntimeModulePrefix}/${encodePathKey('pkg-uuid')}.js`
	const merged = mergePackageGraphBindings(
		{
			modules: [
				{
					name: localExecuteGatewayFetchShimModuleName,
					esModule: baseShim,
				},
				{
					name: 'kody:@someone/dep/util',
					esModule: 'export const suffix = "!pub"\n',
				},
			],
			imports: ['kody:@someone/dep/util'],
			packageBindings: { 'dep-uuid': 'kpb1.dep.sig' },
			packageIdsByImport: { 'kody:@someone/dep/util': 'dep-uuid' },
		},
		{
			modules: [
				{
					name: localExecuteGatewayFetchShimModuleName,
					esModule: probeShim,
				},
				{
					name: facadePath,
					esModule: 'export async function createAuthenticatedFetch() {}\n',
				},
			],
			imports: ['kody:@someone/pkg/export'],
			packageBindings: { 'pkg-uuid': 'kpb1.pkg.sig' },
			packageIdsByImport: { 'kody:@someone/pkg/export': 'pkg-uuid' },
		},
	)
	assert.equal(
		merged.modules.find(
			(module) => module.name === localExecuteGatewayFetchShimModuleName,
		)?.esModule,
		baseShim,
	)
	assert.ok(merged.modules.some((module) => module.name === facadePath))
	assert.deepEqual(merged.packageBindings, {
		'dep-uuid': 'kpb1.dep.sig',
		'pkg-uuid': 'kpb1.pkg.sig',
	})
	const embedded = embedMergedBindingsInPrimaryShim(merged)
	const shim = embedded.modules.find(
		(module) => module.name === localExecuteGatewayFetchShimModuleName,
	)
	assert.ok(shim)
	assert.match(shim.esModule!, /"dep-uuid": "kpb1\.dep\.sig"/)
	assert.match(shim.esModule!, /"pkg-uuid": "kpb1\.pkg\.sig"/)
	assert.equal(
		createPackageBindingsLiteral({
			'pkg-uuid': 'kpb1.pkg.sig',
			'dep-uuid': 'kpb1.dep.sig',
		}).includes('__proto__: null'),
		true,
	)
})

test('resolveLocalPackageGraph falls back to local-only when depResolve binding fetch fails', async () => {
	const root = mkdtempSync(join(tmpdir(), 'kody-local-only-fallback-'))
	try {
		mkdirSync(join(root, 'src'), { recursive: true })
		writeFileSync(
			join(root, 'package.json'),
			JSON.stringify({
				name: '@someone/pkg',
				type: 'module',
				exports: { './export': './src/export.ts' },
				kody: { id: 'pkg' },
			}),
		)
		writeFileSync(
			join(root, 'src/export.ts'),
			`export const value = 'local-only'\n`,
		)
		const graph = await resolveLocalPackageGraph({
			apiUrl: 'https://mock.kody.codes',
			token: 'kody_mock_token',
			packageRoot: root,
			code: `import { value } from 'kody:@someone/pkg/export'\nexport default async () => value\n`,
			depResolve: {
				apiUrl: 'https://api.kody.codes',
				token: goodToken,
				fetchFn: async () => {
					throw new Error('network down')
				},
			},
		})
		assert.equal(graph.modules.length, 1)
		assert.equal(graph.modules[0]?.name, 'kody:@someone/pkg/export')
		assert.deepEqual(graph.packageBindings, {})
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
})

test('mergePackageGraphBindings skips nested facades and prefers the root facade path', () => {
	const packageId = 'pkg-uuid'
	const rootFacade = `${packageRuntimeModulePrefix}/${encodePathKey(packageId)}.js`
	const nestedFacade = `.__published_bundle__/x/${rootFacade}`
	const merged = mergePackageGraphBindings(
		{
			modules: [
				{
					name: localExecuteGatewayFetchShimModuleName,
					esModule: 'const __kodyPackageBindings = {\n\t__proto__: null,\n};\n',
				},
			],
			imports: [],
			packageBindings: {},
			packageIdsByImport: {},
		},
		{
			modules: [
				{
					name: nestedFacade,
					esModule: 'export async function createAuthenticatedFetch() {}\n',
				},
				{
					name: rootFacade,
					esModule: 'export async function createAuthenticatedFetch() {}\n',
				},
				{
					name: `.__published_bundle__/x/${localExecuteGatewayFetchShimModuleName}`,
					esModule: 'export {}\n',
				},
			],
			imports: ['kody:@someone/pkg/export'],
			packageBindings: { [packageId]: 'kpb1.pkg.sig' },
			packageIdsByImport: { 'kody:@someone/pkg/export': packageId },
		},
	)
	assert.ok(merged.modules.some((module) => module.name === rootFacade))
	assert.equal(
		merged.modules.some((module) => module.name === nestedFacade),
		false,
	)
	assert.equal(
		resolvePackageRuntimeFacadeImportSpecifier(merged, packageId),
		`/${rootFacade}`,
	)
})
