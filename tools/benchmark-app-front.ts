#!/usr/bin/env node
import { createDynamicWorkerCompatibilityOptions } from '../packages/worker/src/dynamic-worker-compatibility.ts'
import assert from 'node:assert/strict'
import path from 'node:path'
import { build } from 'esbuild'
import { readFile, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { bundleModules } from './ci/worker-skew.ts'
import {
	appBuildOptions,
	buildAppWorker,
	prepareAppBuild,
} from './build-app-front.ts'

const base = {
	compatibilityDate: '2026-10-01',
	compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
}
// Make the production generator visible in this disposable fixture only.
// No test route, extra bridge method or fixture token enters either artifact.
async function childModules() {
	const options = appBuildOptions(true)
	const result = await build({
		...options,
		write: false,
		plugins: [
			...options.plugins,
			{
				name: 'fixture',
				setup(b) {
					b.onLoad(
						{ filter: /[/\\]package-runtime[/\\]package-app\.ts$/ },
						async ({ path }) => ({
							loader: 'ts',
							contents:
								(await readFile(path, 'utf8')) +
								'\nexport {createPackageAppWorkerSource}',
						}),
					)
				},
			},
		],
		stdin: {
			resolveDir: path.resolve('packages/worker/src/package-runtime'),
			contents: `
import {createPackageAppWorkerSource} from './package-app.ts'
import {createRuntimeModuleSource} from './runtime-source-modules.ts'
import {runtimeModulePath} from './module-graph-paths.ts'
export default {fetch(){
return Response.json({
 'app.js':createPackageAppWorkerSource({mainModule:'user.js',packageBindingIds:['fixture'],packageBindingToken:'fixture',identityOnlyOrgSlug:null,packageAppApexHostnames:['kody.run'],packageAppCookiePrefix:'fixture',rewriteNullPackagesInvoke:false,preloadMcpServerNames:false}),
 [runtimeModulePath]:createRuntimeModuleSource(),
 'user.js':'let n=0;export default ()=>Response.json(++n)'
})
}}
`,
		},
	})
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			workers: [
				{
					...base,
					name: 'fixture',
					modules: true,
					script: result.outputFiles[0]!.text,
				},
			],
		}),
	)
	try {
		const response = await mf.dispatchFetch('https://fixture.test/')
		assert.equal(response.status, 200)
		return (await response.json()) as Record<string, string>
	} finally {
		await mf.dispose()
	}
}
const digest = await prepareAppBuild()
const generated = await childModules()
console.log(
	'child bytes',
	Object.values(generated).reduce((n, x) => n + Buffer.byteLength(x), 0),
)

const root = await mkdtemp(path.join(tmpdir(), 'app-front-'))
async function script(name: string, modulesRoot: string) {
	const modules = await bundleModules(modulesRoot, name + '.js')
	console.log(
		name,
		(
			await Promise.all(modules.map(async (m) => (await stat(m.path)).size))
		).reduce((a, b) => a + b, 0),
	)
	return { ...base, name, modulesRoot, modules }
}
async function sample(
	worker: Awaited<ReturnType<typeof script>>,
	withTail: boolean,
) {
	const wrapper = {
		type: 'ESModule' as const,
		path: path.join(worker.modulesRoot, 'benchmark.js'),
		contents: `
import { WorkerEntrypoint } from 'cloudflare:workers'
import original from './${worker.name}.js'
export * from './${worker.name}.js'
export class Fixture extends WorkerEntrypoint {
 settle(name) {
  if (!['packageRuntimeRunStart','packageRuntimeRunFinish'].includes(name)) throw Error(name)
  return {ok:true,value:null}
 }
}
export default {
 async fetch(request,env,ctx) {
  const route = new URL(request.url).pathname
  if (route === '/check-modules') {
   for(const specifier of env.LAZY) await import(specifier)
   const bridge = ctx.exports.PackageAppRuntimeBridge({props:{}})
   const denied = await bridge.settle('notAnAppMethod', [])
   return Response.json(denied.ok)
  }
  if(!route.startsWith('/child')) return original.fetch(request,env,ctx)
  let created = false
  const child = env.APP_LOADER.get(route, () => {
   created = true
   const props = {userId:'fixture',workerId:'fixture',packageApp:{packageId:'fixture',packageName:null}}
   return {
    ...${JSON.stringify(createDynamicWorkerCompatibilityOptions())},
    ...(${withTail} ? {tails:[ctx.exports.DynamicWorkerUsageTail({props})]} : {}),
    mainModule:'app.js',
    modules:env.FIXTURE,
    env:{KODY_RUNTIME:ctx.exports.Fixture({props:{}})},
    globalOutbound:ctx.exports.KodyFetchGateway({props:{}})
   }
  })
  const entry = child.getEntrypoint('PackageAppWorker')
  const start = Date.now()
  const response = await entry.fetch(request)
  const [cold,startedAt] = response.headers.get('x-kody-app-dispatch-timing').split(',')
  return Response.json({created,count:await response.json(),cold,preEntry:Number(startedAt)-start})
 }
}
`,
	}
	const start = performance.now()
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			workers: [
				{
					...worker,
					modules: [wrapper, ...worker.modules],
					workerLoaders: { APP_LOADER: {} },
					bindings: {
						FIXTURE: generated,
						LAZY:
							worker.name === 'package-app-front'
								? worker.modules
										.slice(1)
										.map(
											(m) => './' + path.relative(worker.modulesRoot, m.path),
										)
								: [],
						APP_BASE_URL: 'https://kody.codes',
						PACKAGE_APP_BASE_URL: 'https://kody.run',
						SENTRY_ENVIRONMENT: 'test',
						COOKIE_SECRET: 'fixture',
					},
				},
			],
		}),
	)
	try {
		await mf.ready
		const ready = performance.now()
		const request = async (route: string) => {
			const result = await mf.dispatchFetch('https://kody.run/' + route)
			const body = await result.text()
			assert.equal(result.status, 200, body)
			if (route === '__runtime/health')
				assert.equal(
					result.headers.get('strict-transport-security'),
					'max-age=604800',
				)
			return JSON.parse(body)
		}
		await request('__runtime/health')
		const health = performance.now()
		const child = async (route: string, cold: boolean) => {
			const { preEntry, ...markers } = await request(route)
			assert.deepEqual(markers, {
				created: cold,
				count: cold ? 1 : 2,
				cold: cold ? '1' : '0',
			})
			assert(Number.isFinite(preEntry))
			return Number(preEntry)
		}
		const preEntry = await child('child', true)
		const first = performance.now()
		await child('child', false)
		const warm = performance.now()
		await child('child2', true)
		console.log(
			worker.name,
			withTail ? 'tail' : 'control',
			[
				ready - start,
				health - start,
				first - health,
				warm - first,
				performance.now() - warm,
				preEntry,
			].map((x) => x.toFixed(2)),
		)
		assert.equal(await request('check-modules'), false)
		const redirect = await mf.dispatchFetch('http://app.kody.run/a%2Fb?x=%20', {
			redirect: 'manual',
		})
		assert.equal(redirect.status, 301)
		assert.equal(
			redirect.headers.get('location'),
			'https://app.kody.run/a%2Fb?x=%20',
		)
		assert.equal(
			(await mf.dispatchFetch('https://invalid.label.kody.run/path')).status,
			404,
		)
	} finally {
		await mf.dispose()
	}
}
async function verifyCompute(worker: Awaited<ReturnType<typeof script>>) {
	const caller = await build({
		...appBuildOptions(true),
		write: false,
		stdin: {
			resolveDir: path.resolve('packages/worker/src'),
			contents: `
import {bundleWorkerFiles} from './package-runtime/module-graph-bundle-builders.ts'
import {buildKodyAppClientBundle} from './package-runtime/module-graph-client-bundle.ts'
import {collectRetainedStaticImports} from './repo/unresolved-relative-imports.ts'
import {renderCommunitySvgIcon} from './community/community-icon.ts'
import {runPackageTypecheckLanguageService} from './repo/checks.ts'
import {appCompute} from './app-compute-binding.ts'
export default {async fetch(){
const files={'index.ts':"import {value} from './vendor/lib.js'; export default value",'vendor/lib.js':'export const value=42; /*'+' '.repeat(16*1024)+'*/'}
const entryPoint='index.ts'
const recorder={keys:new Map(),keyPackages:new Map(),packageEntries:new Map(),inlinedSourceFiles:new Set(),inlinedPackages:new Set()}
const worker=await bundleWorkerFiles({files,entryPoint,sharedModules:new Map([['fixture',Promise.resolve()]])},{recorder,fromShared:false,excludedPackages:new Set()})
const client=await buildKodyAppClientBundle({sourceFiles:files,entryPoint})
let rejected=false
try {
 await buildKodyAppClientBundle({sourceFiles:files,entryPoint,env:{}})
} catch(error) {
 rejected=error.message.includes('Missing private compute Wasm policy bindings')
}
if(!rejected)throw Error('Missing Wasm policy bindings must fail closed')
const retained=await collectRetainedStaticImports(entryPoint,"import './side-effect'",{})
const png=await renderCommunitySvgIcon('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64"/></svg>')
const check=await runPackageTypecheckLanguageService({sourceFiles:files,targets:[{kind:'module',path:entryPoint,emittedEventTopics:[]}]})
const patch=await appCompute().patch('invalid',{delete_sheet:{sheet_id:'missing'}},null)
return Response.json({worker:JSON.stringify(worker).includes('.__kody_shared__'),client:JSON.stringify(client).includes('42'),retained:retained.has('./side-effect'),png:png[0],types:check.ok,invalid:!patch.ok,recorder:[...recorder.keys]})
}}
`,
		},
	})
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			workers: [
				{
					...base,
					name: 'caller',
					modules: true,
					serviceBindings: {
						APP_COMPUTE: { name: worker.name, entrypoint: 'AppCompute' },
					},
					script: caller.outputFiles[0]!.text,
				},
				worker,
			],
		}),
	)
	try {
		const response = await mf.dispatchFetch('https://fixture.test/')
		const body = await response.text()
		assert.equal(response.status, 200, body)
		assert.deepEqual(JSON.parse(body), {
			worker: true,
			client: true,
			retained: true,
			png: 137,
			types: true,
			invalid: true,
			recorder: [['~src+vendor+lib.js', 'vendor/lib.js']],
		})
		console.log('compute RPC passed')
	} finally {
		await mf.dispose()
	}
}
try {
	const baselineDir = process.argv[2]
	assert(
		baselineDir,
		'Usage: node tools/benchmark-app-front.ts <runtime dry-run output directory>',
	)
	const runtimePath = path.resolve(baselineDir)
	await stat(path.join(runtimePath, 'runtime-worker.js'))
	console.log('Runtime baseline:', runtimePath)
	const runtime = await script('runtime-worker', runtimePath)
	const frontDir = path.join(root, 'front'),
		computeDir = path.join(root, 'compute')
	console.log(await buildAppWorker('package-app-front', frontDir, digest))
	console.log(await buildAppWorker('app-compute-worker', computeDir, digest))
	const front = await script('package-app-front', frontDir)
	await verifyCompute(await script('app-compute-worker', computeDir))
	console.log(
		'ms: ready, through health, first child, warm child, new ID, first pre-entry',
	)
	for (let i = 0; i < 5; i++)
		for (const worker of i % 2 ? [front, runtime] : [runtime, front])
			for (const withTail of [true, false]) await sample(worker, withTail)
} finally {
	await rm(root, { recursive: true, force: true })
}
