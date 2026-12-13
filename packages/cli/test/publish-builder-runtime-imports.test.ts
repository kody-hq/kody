import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildPublishBuilder } from '../../../tools/build-publish-builder.mjs'
import { loadPublishBuilder } from '../src/local-publish-build.js'

const base64 = (text: string) => Buffer.from(text).toString('base64')

/**
 * Runs the builder the CLI ships (bundled, in a real workerd), not the
 * worker source it is built from: a module the bundle leaves unresolved only
 * fails here. When the source parser was one, every target kept its raw
 * `kody:runtime` import and the published app 500ed on every route.
 */
test('the shipped publish builder rewrites kody:runtime in app, job, and export bundles', async () => {
	const builderDir = mkdtempSync(join(tmpdir(), 'kody-builder-under-test-'))
	const previous = process.env.KODY_PUBLISH_BUILDER_DIR
	process.env.KODY_PUBLISH_BUILDER_DIR = builderDir
	try {
		await buildPublishBuilder({ outDir: builderDir })
		const builder = await loadPublishBuilder()
		const built = await builder
			.buildPublishTargets({
				files: [
					{
						path: 'package.json',
						base64: base64(
							JSON.stringify({
								name: '@me/runtime-app',
								version: '1.0.0',
								exports: { '.': './src/index.ts' },
								kody: {
									id: 'runtime-app',
									description: 'App that imports kody:runtime',
									app: { entry: './src/app.ts' },
									jobs: {
										tick: {
											entry: './src/tick.ts',
											schedule: { type: 'interval', every: '1h' },
										},
									},
								},
							}),
						),
					},
					{
						path: 'src/index.ts',
						base64: base64(
							`import { packageContext } from 'kody:runtime'\nexport default async function main() {\n\treturn packageContext?.packageId ?? null\n}\n`,
						),
					},
					{
						path: 'src/tick.ts',
						base64: base64(
							`import { packageContext } from 'kody:runtime'\nexport default async function tick() {\n\treturn packageContext?.packageId ?? null\n}\n`,
						),
					},
					{
						path: 'src/app.ts',
						base64: base64(
							`import { packageContext } from 'kody:runtime'\nexport default {\n\tasync fetch() {\n\t\treturn new Response(packageContext?.packageId ?? 'none')\n\t},\n}\n`,
						),
					},
				],
				sourceRoot: '/',
				manifestPath: 'package.json',
				rootPackageId: 'pkg-1',
				userId: 'user-1',
				baseUrl: 'https://kody.test',
			})
			.finally(() => builder.close())
		const kinds = built.targets.map(
			(entry) => `${entry.target.kind}:${entry.target.bundleKind}`,
		)
		for (const kind of [
			'app:app',
			'job:module',
			'module:module',
			'importable-module:importable-module',
		]) {
			assert.ok(kinds.includes(kind), `${kind} in ${kinds.join(', ')}`)
		}
		for (const entry of built.targets) {
			const label = `${entry.target.bundleKind} ${entry.target.entryPoint}`
			const sources = Object.values(entry.modules).map((bytes) =>
				Buffer.from(bytes).toString('utf8'),
			)
			for (const source of sources) {
				assert.doesNotMatch(source, /["']kody:/, label)
			}
			assert.ok(
				sources.some((source) =>
					source.includes('.__kody_virtual__/runtime.js'),
				),
				`${label} imports the runtime module Kody supplies`,
			)
		}
	} finally {
		if (previous === undefined) delete process.env.KODY_PUBLISH_BUILDER_DIR
		else process.env.KODY_PUBLISH_BUILDER_DIR = previous
		rmSync(builderDir, { recursive: true, force: true })
	}
})

/**
 * The shipped builder must typecheck without reaching npm, so it carries
 * TypeScript's lib files. `toUpperCase` is declared only in lib.es5.d.ts:
 * the arity error proves the builder loaded the libs, and the bundle must not
 * name the npm tarball it would otherwise download.
 */
test('the shipped publish builder typechecks with embedded TypeScript lib files', async () => {
	const builderDir = mkdtempSync(join(tmpdir(), 'kody-builder-under-test-'))
	const previous = process.env.KODY_PUBLISH_BUILDER_DIR
	process.env.KODY_PUBLISH_BUILDER_DIR = builderDir
	try {
		await buildPublishBuilder({ outDir: builderDir })
		assert.doesNotMatch(
			readFileSync(join(builderDir, 'publish-builder.js'), 'utf8'),
			/registry\.npmjs\.org\/typescript\//,
		)
		const builder = await loadPublishBuilder()
		await assert.rejects(
			builder
				.buildPublishTargets({
					files: [
						{
							path: 'package.json',
							base64: base64(
								JSON.stringify({
									name: '@me/typed',
									version: '1.0.0',
									exports: { '.': './src/index.ts' },
									kody: { id: 'typed', description: 'Typechecked export' },
								}),
							),
						},
						{
							path: 'tsconfig.json',
							base64: base64(
								JSON.stringify({ compilerOptions: { strict: true } }),
							),
						},
						{
							path: 'src/index.ts',
							base64: base64(
								`export default async function main() {\n\treturn 'kody'.toUpperCase(1)\n}\n`,
							),
						},
					],
					sourceRoot: '/',
					manifestPath: 'package.json',
					rootPackageId: 'pkg-1',
					userId: 'user-1',
					baseUrl: 'https://kody.test',
				})
				.finally(() => builder.close()),
			/Typecheck failed[\s\S]*Expected 0 arguments, but got 1/,
		)
	} finally {
		if (previous === undefined) delete process.env.KODY_PUBLISH_BUILDER_DIR
		else process.env.KODY_PUBLISH_BUILDER_DIR = previous
		rmSync(builderDir, { recursive: true, force: true })
	}
})

/**
 * `--build local` validates the manifest with the builder this CLI ships, so
 * a webhook verification type the worker accepts must also be in the bundle.
 */
test('the shipped publish builder accepts oidc-jwt webhook verification', async () => {
	const builderDir = mkdtempSync(join(tmpdir(), 'kody-builder-under-test-'))
	const previous = process.env.KODY_PUBLISH_BUILDER_DIR
	process.env.KODY_PUBLISH_BUILDER_DIR = builderDir
	const build = (
		builder: Awaited<ReturnType<typeof loadPublishBuilder>>,
		issuer: string,
	) =>
		builder.buildPublishTargets({
			files: [
				{
					path: 'package.json',
					base64: base64(
						JSON.stringify({
							name: '@acme/pubsub-push',
							version: '1.0.0',
							exports: { './push': './src/push.ts' },
							kody: {
								id: 'pubsub-push',
								description: 'OIDC-signed push receiver',
								webhooks: [
									{
										name: 'push',
										export: './push',
										verification: {
											type: 'oidc-jwt',
											issuer,
											jwksUrl: 'https://issuer.example.com/jwks',
											audience: 'https://receiver.example.com/push',
										},
									},
								],
							},
						}),
					),
				},
				{
					path: 'src/push.ts',
					base64: base64(
						`export default async function push() {\n\treturn 'ok'\n}\n`,
					),
				},
			],
			sourceRoot: '/',
			manifestPath: 'package.json',
			rootPackageId: 'pkg-1',
			userId: 'user-1',
			baseUrl: 'https://kody.test',
		})
	try {
		await buildPublishBuilder({ outDir: builderDir })
		const builder = await loadPublishBuilder()
		try {
			const built = await build(builder, 'https://issuer.example.com')
			assert.ok(built.targets.length > 0)
			await assert.rejects(
				build(builder, 'http://issuer.example.com'),
				/issuer/,
			)
		} finally {
			await builder.close()
		}
	} finally {
		if (previous === undefined) delete process.env.KODY_PUBLISH_BUILDER_DIR
		else process.env.KODY_PUBLISH_BUILDER_DIR = previous
		rmSync(builderDir, { recursive: true, force: true })
	}
})

test('built publish builder streams non-zero tagged .wasm modules with verified bytes', async () => {
	const builderDir = mkdtempSync(join(tmpdir(), 'kody-publish-builder-wasm-'))
	const previous = process.env.KODY_PUBLISH_BUILDER_DIR
	process.env.KODY_PUBLISH_BUILDER_DIR = builderDir
	const rawWasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
	try {
		await buildPublishBuilder({ outDir: builderDir })
		const builder = await loadPublishBuilder()
		try {
			const built = await builder.buildPublishTargets({
				files: [
					{
						path: 'package.json',
						base64: base64(
							JSON.stringify({
								name: '@test/wasm-pkg',
								exports: { '.': './src/index.ts' },
								kody: { id: 'wasm-pkg', description: 'Wasm publish test' },
							}),
						),
					},
					{ path: 'README.md', base64: base64('# wasm-pkg\n') },
					{ path: 'AGENTS.md', base64: base64('# wasm-pkg\n') },
					{
						path: 'src/index.ts',
						base64: base64(
							`import mod from './add.wasm'\nexport default async function () {\n\treturn mod instanceof WebAssembly.Module\n}\n`,
						),
					},
					{
						path: 'src/add.wasm',
						base64: rawWasm.toString('base64'),
					},
				],
				sourceRoot: '/',
				manifestPath: 'package.json',
				rootPackageId: 'pkg-wasm',
				userId: 'user-1',
				baseUrl: 'https://kody.test',
			})
			assert.equal(built.targets.length, 2)
			const wasmModules = built.targets.flatMap((entry) =>
				Object.entries(entry.modules).filter(([modulePath]) =>
					modulePath.endsWith('.wasm'),
				),
			)
			assert.equal(wasmModules.length, 2)
			const expectedTagged = Buffer.concat([
				Buffer.from('wasm\0', 'utf8'),
				rawWasm,
			])
			for (const [, bytes] of wasmModules) {
				assert.deepEqual(bytes, new Uint8Array(expectedTagged))
			}
		} finally {
			await builder.close()
		}
	} finally {
		if (previous === undefined) delete process.env.KODY_PUBLISH_BUILDER_DIR
		else process.env.KODY_PUBLISH_BUILDER_DIR = previous
		rmSync(builderDir, { recursive: true, force: true })
	}
})
