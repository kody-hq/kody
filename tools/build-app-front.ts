import { isExecutedDirectly } from './node-runtime.ts'
import { ensureGuideCatalogModules } from './build-guide-catalog-modules.ts'
import { ensureWorkerBundlerModules } from './build-worker-bundler-modules.ts'
import {
	buildServedPublishBuilder,
	publishBuilderDigestDefine,
} from './vite-publish-builder.ts'
import { kodyGeneratedEsModuleNames } from './worker-additional-module-allowlist.ts'
import {
	packFrontPublicSuffixData,
	renderPackedDisposableEmailDomains,
} from './pack-app-front-data.ts'
import { transform, build, type BuildOptions } from 'esbuild'
import { builtinModules } from 'node:module'
import path from 'node:path'
import { readFile, mkdir, copyFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

// Preserve laziness for generated modules that already ship independently.
// Never glob the generated directory or carry the compiler into the front.
const lazy = new Set([
	'./generated/guide-catalog.mjs',
	...kodyGeneratedEsModuleNames
		.filter((x) => !x.startsWith('worker-bundler'))
		.map((x) => './node_modules/.kody-generated/' + x),
])
export async function buildAppWorker(
	name: 'package-app-front' | 'app-compute-worker',
	outdir: string,
	digest: string,
) {
	const front = name === 'package-app-front'
	await mkdir(outdir)
	const options = appBuildOptions(front)
	const r = await build({
		...options,
		define: {
			...options.define,
			[publishBuilderDigestDefine]: JSON.stringify(digest),
		},
		plugins: [
			...options.plugins,
			{
				name: 'lazy-front-modules',
				setup(b) {
					if (front)
						b.onResolve({ filter: /\.mjs$/ }, (arg) => {
							if (arg.kind === 'dynamic-import' && lazy.has(arg.path))
								return { path: arg.path, external: true }
						})
				},
			},
		],
		entryPoints: ['packages/worker/src/' + name + '.ts'],
		outdir,
		write: false,
	})
	const [file] = r.outputFiles
	assert(file && r.outputFiles.length === 1)
	const outputs = Object.values(r.metafile.outputs)
	const [main] = outputs
	assert(main && outputs.length === 1)
	if (front) {
		assert(main.bytes < 12_000_000)
		for (const input of Object.keys(main.inputs)) {
			assert(
				!/packages\/worker\/src\/(?:runtime-worker|entitlements\/user-meter-do|files\/hyperframes-import)\.ts$|capability-manifest\.generated\.mjs$|@univerjs\/engine-render|typescript\/lib\/typescript\.js|(?:^|\/)node_modules\/parse5\//.test(
					input,
				),
				input,
			)
		}
	}
	for (const { path: asset } of main.imports) {
		if (/^(node|cloudflare):/.test(asset)) continue
		if (front && lazy.has(asset)) {
			const dest = path.join(outdir, asset)
			await mkdir(path.dirname(dest), { recursive: true })
			const source = asset.endsWith('/disposable-email-domains.mjs')
				? renderPackedDisposableEmailDomains()
				: await readFile(path.join('packages/worker/src', asset), 'utf8')
			const { code } = await transform(source, {
				minify: true,
				keepNames: true,
				format: 'esm',
				target: 'es2022',
			})
			await writeFile(dest, code)
			continue
		}
		assert(
			!front && (asset === './esbuild.wasm' || asset === './index_bg.wasm'),
			asset,
		)
		await copyFile(
			asset === './esbuild.wasm'
				? 'packages/worker/src/node_modules/.kody-generated/esbuild.wasm'
				: 'node_modules/@resvg/resvg-wasm/index_bg.wasm',
			path.join(outdir, asset),
		)
	}
	await writeFile(file.path, file.contents)
	return main.bytes
}
export function appBuildOptions(front: boolean) {
	return {
		define: { __KODY_APP_FRONT__: String(front) },
		bundle: true,
		format: 'esm',
		splitting: false,
		platform: 'browser',
		target: 'es2022',
		minify: true,
		keepNames: !front,
		metafile: true,
		conditions: ['workerd', 'worker'],
		external: ['cloudflare:*', 'node:*'],
		loader: { '.md': 'text' },
		alias: { xstate: './node_modules/xstate/dist/xstate.esm.js' },
		plugins: [
			...(front ? [packFrontPublicSuffixData] : []),
			{
				name: 'cf',
				setup(b) {
					b.onResolve({ filter: /.*/ }, (arg) => {
						if (builtinModules.includes(arg.path))
							return { path: 'node:' + arg.path, external: true }
						if (arg.path.endsWith('.wasm'))
							return { path: './' + arg.path.split('/').pop(), external: true }
					})
				},
			},
		],
	} satisfies BuildOptions
}

export async function prepareAppBuild() {
	await Promise.all([ensureGuideCatalogModules(), ensureWorkerBundlerModules()])
	return (await buildServedPublishBuilder()).digest
}
if (isExecutedDirectly(import.meta.url)) {
	const root = process.argv[2]
	assert(root, 'Supply a fresh output directory')
	await mkdir(root)
	const digest = await prepareAppBuild()
	for (const name of ['package-app-front', 'app-compute-worker'] as const) {
		console.log(name, await buildAppWorker(name, path.join(root, name), digest))
	}
}
