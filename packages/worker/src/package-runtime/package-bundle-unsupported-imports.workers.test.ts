import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import {
	buildKodyAppBundle,
	buildKodyAppClientBundle,
	buildKodyImportableModuleBundle,
	buildKodyModuleBundle,
} from '#worker/package-runtime/module-graph.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'

// `(module (func (export "add") (param i32 i32) (result i32) ...))`, kept
// byte-for-byte the way publish snapshots binary files.
const addWasm = String.fromCharCode(
	0,
	97,
	115,
	109,
	1,
	0,
	0,
	0,
	1,
	7,
	1,
	96,
	2,
	127,
	127,
	1,
	127,
	3,
	2,
	1,
	0,
	7,
	7,
	1,
	3,
	97,
	100,
	100,
	0,
	0,
	10,
	9,
	1,
	7,
	0,
	32,
	0,
	32,
	1,
	106,
	11,
)

function appSourceFiles(app: string, extra: Record<string, string> = {}) {
	return {
		'package.json': JSON.stringify({
			name: '@kody/wasm-app',
			kody: { id: 'wasm-app', app: { entry: './src/app.ts' } },
		}),
		'src/app.ts': app,
		'src/add.wasm': addWasm,
		...extra,
	}
}

async function appBundleError(sourceFiles: Record<string, string>) {
	silenceIncidentalRuntimeWarnings()
	return await buildKodyAppBundle({
		env,
		baseUrl: 'https://kody.dev',
		userId: 'user-wasm-imports',
		sourceFiles,
		entryPoint: 'src/app.ts',
	}).then(
		() => null,
		(error: unknown) =>
			error instanceof Error ? error.message : String(error),
	)
}

test(
	'app entry .wasm imports bundle as a content-addressed Wasm module',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const bundle = await buildKodyAppBundle({
			env,
			baseUrl: 'https://kody.dev',
			userId: 'user-wasm-imports',
			sourceFiles: appSourceFiles(
				"import add from './add.wasm'\nexport default { fetch: () => new Response(String(add)) }\n",
			),
			entryPoint: 'src/app.ts',
		})
		const wasmModules = Object.entries(bundle.modules).filter(([path]) =>
			path.endsWith('.wasm'),
		)
		expect(wasmModules).toHaveLength(1)
		const [path, module] = wasmModules[0]!
		expect(path).toMatch(/\.__kody_wasm__\/[0-9a-f]{64}\.wasm$/)
		expect(new Uint8Array((module as { wasm: ArrayBuffer }).wasm)).toEqual(
			Uint8Array.from(addWasm, (char) => char.charCodeAt(0)),
		)
		const mainModule = bundle.modules[bundle.mainModule]
		expect(
			String(typeof mainModule === 'string' ? mainModule : mainModule?.js),
		).toContain('.__kody_wasm__/')
	},
)

test(
	'dynamic .wasm imports fail with a static import hint',
	{ timeout: 60_000 },
	async () => {
		const message = await appBundleError(
			appSourceFiles(
				"export default { fetch: async () => new Response(String(await import('./add.wasm'))) }\n",
			),
		)
		expect(message).toContain('Cannot import "./add.wasm"')
		expect(message).toContain('must be a static import')
	},
)

test(
	'.wasm imports that are not WebAssembly fail before the loader compiles them',
	{ timeout: 60_000 },
	async () => {
		const message = await appBundleError(
			appSourceFiles(
				"import add from './add.wasm'\nexport default { fetch: () => new Response(String(add)) }\n",
				{ 'src/add.wasm': 'export default 1\n' },
			),
		)
		expect(message).toContain(
			'Cannot import "./add.wasm": Not a WebAssembly binary',
		)
	},
)

test(
	'other binary imports name the file instead of a JavaScript parse error',
	{ timeout: 60_000 },
	async () => {
		const message = await appBundleError(
			appSourceFiles(
				"import blob from './blob.bin'\nexport default { fetch: () => new Response(String(blob)) }\n",
				{ 'src/blob.bin': addWasm },
			),
		)
		expect(message).toContain(
			'Cannot bundle "src/blob.bin": it is a binary file',
		)
		expect(message).not.toContain('Unexpected')
	},
)

test(
	'a plain browser client .wasm import names ?url',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const message = await buildKodyAppClientBundle({
			sourceFiles: appSourceFiles('export {}\n', {
				'src/client.ts': "import add from './add.wasm'\nconsole.log(add)\n",
				'src/add.wasm': addWasm,
			}),
			entryPoint: 'src/client.ts',
		}).then(
			() => null,
			(error: unknown) =>
				error instanceof Error ? error.message : String(error),
		)
		expect(message).toContain('Cannot import "./add.wasm"')
		expect(message).toContain('import url from "./add.wasm?url"')
		expect(message).toContain('WebAssembly.instantiateStreaming')
	},
)

test(
	'a browser client .wasm?url import bundles to the hashed asset URL',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const bundle = await buildKodyAppClientBundle({
			sourceFiles: appSourceFiles('export {}\n', {
				'src/client.ts': "import url from './add.wasm?url'\nconsole.log(url)\n",
				'src/add.wasm': addWasm,
			}),
			entryPoint: 'src/client.ts',
		})
		const wasmPath = Object.keys(bundle.modules).find((path) =>
			path.endsWith('.wasm'),
		)
		const sha256 = wasmPath?.match(/([0-9a-f]{64})\.wasm$/)?.[1]
		expect(sha256).toBeDefined()
		expect(bundle.modules[bundle.mainModule]).toContain(`./wasm/${sha256}.wasm`)
		expect(bundle.modules[bundle.mainModule]).toContain('import.meta.url')
	},
)

test(
	'JavaScript with a literal NUL in a string still bundles',
	{ timeout: 60_000 },
	async () => {
		const message = await appBundleError(
			appSourceFiles(
				"import { sep } from './sep.ts'\nexport default { fetch: () => new Response(sep) }\n",
				{ 'src/sep.ts': 'export const sep = "a\0b"\n' },
			),
		)
		expect(message).toBeNull()
	},
)

test(
	'ad hoc execute .wasm imports point at published packages',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const message = await buildKodyModuleBundle({
			env,
			baseUrl: 'https://kody.dev',
			userId: 'user-wasm-imports',
			sourceFiles: {
				'src/run.ts':
					"import add from './add.wasm'\nexport default () => String(add)\n",
				'src/add.wasm': addWasm,
			},
			entryPoint: 'src/run.ts',
			bundleContext: 'ad-hoc-execute',
		}).then(
			() => null,
			(error: unknown) =>
				error instanceof Error ? error.message : String(error),
		)
		expect(message).toContain(
			'WebAssembly is only available through a published package',
		)
	},
)

test(
	'a saved package import bundle fails on a relative import of a file the package does not contain',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const importableBundle = (extra: Record<string, string>) =>
			buildKodyImportableModuleBundle({
				env,
				baseUrl: 'https://kody.dev',
				userId: 'user-relative-imports',
				sourceFiles: {
					'package.json': JSON.stringify({
						name: '@kody/dangling-import',
						exports: { './greet': './greet.js' },
						kody: { id: 'dangling-import', description: 'Dangling import' },
					}),
					'greet.js':
						"import { greet } from './helper.js'\nexport default async function run() { return greet() }\n",
					...extra,
				},
				entryPoint: 'greet.js',
			})
		const message = await importableBundle({}).then(
			() => null,
			(error: unknown) =>
				error instanceof Error ? error.message : String(error),
		)
		expect(message).toContain(
			'Cannot resolve "./helper.js" imported from "greet.js": no file at that path is in the package. Add the file or fix the import path.',
		)
		const bundle = await importableBundle({
			'helper.js': "export function greet() { return 'hi' }\n",
		})
		expect(Object.keys(bundle.modules)).toContain(bundle.mainModule)
	},
)
