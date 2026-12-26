import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
	publishBuilderArtifactPath,
	publishBuilderDiscoveryPath,
} from '@kody-internal/shared/publish-builder-artifact.ts'
import type { PublishBuildPlan } from '@kody-internal/shared/execution-context-protocol/frames.ts'
import { buildPublishBuilder } from '../../../tools/build-publish-builder.mjs'
import { buildServedPublishBuilder } from '../../../tools/vite-publish-builder.ts'
import { loadPublishBuilder } from '../src/local-publish-build.js'
import { resolvePublishBuilderArtifact } from '../src/publish-builder-artifact.js'

const apiUrl = 'https://api.example.test'
const offline = async () => {
	throw new TypeError('offline')
}
const oldServer = async () => new Response(null, { status: 404 })

test('uses only an exact same-origin digest, caches atomically and preserves offline checks', async (t) => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'publish-builder-cache-'))
	t.after(() => rmSync(cacheDir, { recursive: true, force: true }))
	const bytes = Buffer.from('artifact fixture')
	const digest = createHash('sha256').update(bytes).digest('hex')
	const requests: Array<string> = []
	const fetchFn: typeof fetch = async (url, init) => {
		assert.equal(init?.redirect, 'manual')
		requests.push(String(url))
		return new Response(bytes)
	}
	const options = { cacheDir, apiUrl, digest, mode: 'publish' as const }
	assert.deepEqual(
		await resolvePublishBuilderArtifact({ ...options, fetchFn }),
		{ bytes },
	)
	assert.deepEqual(requests, [apiUrl + publishBuilderArtifactPath(digest)])
	const originKey = createHash('sha256').update(apiUrl).digest('hex')
	assert.deepEqual(
		readdirSync(join(cacheDir, 'publish-builders', originKey)).sort(),
		[digest, 'current'].sort(),
	)
	assert.deepEqual(
		await resolvePublishBuilderArtifact({ ...options, fetchFn: offline }),
		{ bytes },
	)
	assert.deepEqual(
		await resolvePublishBuilderArtifact({
			cacheDir,
			apiUrl,
			mode: 'check',
			fetchFn: offline,
		}),
		{ bytes },
	)
	await assert.rejects(
		resolvePublishBuilderArtifact({
			cacheDir,
			apiUrl,
			mode: 'publish',
			fetchFn: offline,
		}),
		/offline/,
	)
	await assert.rejects(
		resolvePublishBuilderArtifact({
			cacheDir,
			apiUrl,
			mode: 'publish',
			fetchFn: async (url) => {
				assert.equal(String(url), apiUrl + publishBuilderDiscoveryPath)
				return Response.json({ digest })
			},
		}),
		/did not pin a builder digest/,
	)
	await assert.rejects(
		resolvePublishBuilderArtifact({
			...options,
			apiUrl: 'https://different.example.test',
			fetchFn: offline,
		}),
		/offline/,
	)
	await assert.rejects(
		resolvePublishBuilderArtifact({
			...options,
			digest: '0'.repeat(64),
			fetchFn,
		}),
		/does not match its advertised digest/,
	)
	await assert.rejects(
		resolvePublishBuilderArtifact({
			...options,
			digest: '1'.repeat(64),
			fetchFn: async () =>
				Response.redirect('https://different.example.test/builder'),
		}),
		/HTTP 302/,
	)
})

test('old-server and cold-offline checks use the frozen v3 builder with a notice', async (t) => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'publish-builder-fallback-'))
	t.after(() => rmSync(cacheDir, { recursive: true, force: true }))
	for (const [mode, fetchFn, reason] of [
		['publish', oldServer, /server does not advertise/],
		['check', oldServer, /server does not advertise/],
		['check', offline, /offline with no cached builder/],
	] as const) {
		const notices: Array<string> = []
		const builder = await loadPublishBuilder({
			apiUrl,
			mode,
			cacheDir,
			fetchFn,
			log: (line) => notices.push(line),
		})
		await builder.close()
		assert.equal(builder.publishBuilderVersion, 3)
		assert.equal(notices.length, 1)
		assert.match(notices[0]!, /Using the embedded v3 publish builder/)
		assert.match(notices[0]!, reason)
	}
})

test('an explicit offline check never fetches and uses only a verified cache or the frozen v3 builder', async (t) => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'publish-builder-offline-'))
	t.after(() => rmSync(cacheDir, { recursive: true, force: true }))
	const fetchFn = t.mock.fn(async () => new Response(null, { status: 503 }))
	const log = t.mock.fn<(line: string) => void>()
	const options = { apiUrl, mode: 'offline-check' as const, cacheDir, fetchFn }
	const builder = await loadPublishBuilder({ ...options, log })
	await builder.close()
	assert.equal(builder.publishBuilderVersion, 3)
	assert.match(
		log.mock.calls[0]!.arguments[0],
		/Using the embedded v3 publish builder/,
	)

	const bytes = Buffer.from('artifact fixture')
	const digest = createHash('sha256').update(bytes).digest('hex')
	await resolvePublishBuilderArtifact({
		...options,
		mode: 'publish',
		digest,
		fetchFn: async () => new Response(bytes),
	})
	assert.deepEqual(await resolvePublishBuilderArtifact(options), { bytes })
	const originKey = createHash('sha256').update(apiUrl).digest('hex')
	writeFileSync(
		join(cacheDir, 'publish-builders', originKey, digest),
		'corrupt',
	)
	assert.deepEqual(await resolvePublishBuilderArtifact(options), {
		fallback: 'offline',
	})
	assert.equal(fetchFn.mock.callCount(), 0)
})

test('the served artifact builds the same JS and Wasm bytes as the cloud bundlers', async (t) => {
	const directory = mkdtempSync(join(tmpdir(), 'publish-builder-parity-'))
	const previous = process.env.KODY_PUBLISH_BUILDER_DIR
	t.after(() => {
		if (previous === undefined) delete process.env.KODY_PUBLISH_BUILDER_DIR
		else process.env.KODY_PUBLISH_BUILDER_DIR = previous
		rmSync(directory, { recursive: true, force: true })
	})
	const { bytes, digest } = await buildServedPublishBuilder()
	const local = await loadPublishBuilder({
		apiUrl,
		mode: 'publish',
		digest,
		cacheDir: directory,
		fetchFn: async (url) => {
			assert.equal(String(url), apiUrl + publishBuilderArtifactPath(digest))
			return new Response(new Uint8Array(bytes))
		},
	})
	const rawWasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])
	const source = {
		'package.json': JSON.stringify({
			name: '@test/wasm-pkg',
			exports: { '.': './index.ts' },
			kody: {
				id: 'wasm-pkg',
				description: 'Wasm parity fixture',
				app: { entry: './app.ts', client: './client.ts' },
			},
		}),
		'index.ts':
			'import mod from "./add.wasm"; export default function run() { return mod instanceof WebAssembly.Module }',
		'client.ts':
			'import url from "./add.wasm?url"; const browserWasmLocation = url; export { browserWasmLocation as wasmUrl }',
		'add.wasm': rawWasm,
	}
	const plan: PublishBuildPlan = {
		manifestSha256: createHash('sha256')
			.update(source['package.json'])
			.digest('hex'),
		rootManifest: JSON.parse(source['package.json']),
		artifactTargets: [
			...(['module', 'importable-module'] as const).map((kind) => ({
				kind,
				bundleKind: kind,
				entryPoint: 'index.ts',
				artifactName: '.',
			})),
			{ kind: 'app-client', bundleKind: 'app-client', entryPoint: 'client.ts' },
		],
		typecheckTargets: [
			{ path: 'index.ts', kind: 'module', emittedEventTopics: [] },
		],
	}
	const input = {
		files: Object.entries(source).map(([path, contents]) => ({
			path,
			base64: Buffer.from(contents).toString('base64'),
		})),
		sourceRoot: '/',
		manifestPath: 'package.json',
		plan,
		rootPackageId: 'pkg-wasm',
		userId: 'user-1',
		baseUrl: apiUrl,
	}
	const built = await local
		.buildPublishTargets(input)
		.finally(() => local.close())
	assert.equal(built.targets.length, 3)
	assert(
		built.targets.every((entry) =>
			Object.keys(entry.modules).some((path) => path.endsWith('.wasm')),
		),
	)
	const client = built.targets.find(
		({ target }) => target.kind === 'app-client',
	)
	assert.ok(client)
	const code = new TextDecoder().decode(client.modules[client.mainModule])
	assert.match(code, /\.\/wasm\/[a-f0-9]{64}\.wasm/)
	assert.match(code, /\bas wasmUrl\b/)
	assert.doesNotMatch(code, /browserWasmLocation|\/\/ client\.ts/)
	const worker = (path: string) =>
		JSON.stringify(
			fileURLToPath(new URL(`../../worker/src/${path}`, import.meta.url)),
		)
	const harness = join(directory, 'cloud.mjs')
	writeFileSync(
		harness,
		`
		import { buildKodyAppClientBundle, buildKodyModuleBundle, buildKodyImportableModuleBundle } from ${worker('package-runtime/module-graph.ts')};
		import { workerLoaderModuleBytes } from ${worker('publish-offload/module-hashes.ts')};
		import { preparePublishBuildSourceTree } from ${worker('publish-offload/source-tree.ts')};
		import { buildPublishedPackageArtifactTargetBundle } from ${worker('package-runtime/published-bundle-artifact-persist.ts')};
		export default { async fetch(request) {
			const input = await request.json();
			const tree = await preparePublishBuildSourceTree({
				sourceRoot: input.sourceRoot,
				files: input.files.map(({ path, base64 }) => ({
					path, bytes: Uint8Array.from(atob(base64), c => c.charCodeAt(0))
				})),
			});
			const events = [{ type: 'files', files: tree.manifest }];
			for (const target of input.plan.artifactTargets) {
				const shared = {
					env: {}, sourceFiles: tree.sourceFiles, rootManifest: input.plan.rootManifest,
					userId: input.userId, rootPackageId: input.rootPackageId, baseUrl: input.baseUrl,
					linkKodyPackageImports: true,
				};
				const bundle = await buildPublishedPackageArtifactTargetBundle({
					target,
					buildAppClientBundle: ({ entryPoint }) => buildKodyAppClientBundle({ ...shared, entryPoint }),
					buildModuleBundle: ({ entryPoint }) => buildKodyModuleBundle({ ...shared, entryPoint }),
					buildImportableModuleBundle: ({ entryPoint }) => buildKodyImportableModuleBundle({ ...shared, entryPoint }),
				});
				events.push({ type: 'target', target,
					mainModule: bundle.mainModule, modules: Object.fromEntries(Object.entries(bundle.modules).map(([path, module]) =>
						[path, btoa(String.fromCharCode(...workerLoaderModuleBytes(module)))])) });
			}
			events.push({ type: 'done' });
			return new Response(events.map(event => JSON.stringify(event)).join('\\n') + '\\n');
		} };
	`,
	)
	await buildPublishBuilder({ outDir: directory, entryPoint: harness })
	process.env.KODY_PUBLISH_BUILDER_DIR = directory
	const cloud = await loadPublishBuilder()
	const rebuilt = await cloud
		.buildPublishTargets(input)
		.finally(() => cloud.close())
	assert.deepEqual(built, rebuilt)
})
