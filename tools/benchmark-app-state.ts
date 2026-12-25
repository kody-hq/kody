#!/usr/bin/env node
// Prepare the baselines from the repository root:
// pnpm run runtime:build
// pnpm exec wrangler deploy --dry-run --config packages/app-state-worker/wrangler.jsonc --outdir .wrangler/state
import assert from 'node:assert/strict'
import path from 'node:path'
import { stat } from 'node:fs/promises'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { bundleModules } from './ci/worker-skew.ts'

const flags = ['nodejs_compat', 'global_fetch_strictly_public']
async function sample(name: string, directory: string, main: string) {
	const modules = await bundleModules(directory, main)
	const bytes = (
		await Promise.all(modules.map(async (m) => (await stat(m.path)).size))
	).reduce((a, b) => a + b, 0)
	const state = name === 'state'
	if (state) assert.ok(bytes < 350 * 1024, 'App state bundle exceeded 350 KiB')
	const limiter: Record<string, { className: string; useSQLite: boolean }> =
		state
			? { LIMITER: { className: 'PackageAppRateLimitBucket', useSQLite: true } }
			: {}
	const started = performance.now()
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			workers: [
				{
					name: 'caller',
					compatibilityDate: '2026-10-01',
					compatibilityFlags: flags,
					modules: true,
					script: `
export default {
 async fetch(request, env) {
  const bucket = env.STORAGE_RUNNER.getByName("fixture")
  if (request.method === "POST") {
   await bucket.setValue({ key: "key", value: "stored" })
   const other = await env.STORAGE_RUNNER.getByName("another").getValue({ key: "key" })
   const leases = []
   if (env.LIMITER) {
    const limit = env.LIMITER.getByName("fixture")
    const now = Date.now()
    for (let i = 0; i < 2; i++) {
     const result = await limit.take({ limit: 1, windowStart: now, resetAtMs: now + 60000 })
     leases.push(result.granted)
    }
   }
   return Response.json({ other, leases })
  }
  return Response.json(await bucket.getValue({ key: "key" }))
 }
}
`,
					durableObjects: {
						...(state
							? {
									LIMITER: {
										className: 'PackageAppRateLimitBucket',
										scriptName: name,
										useSQLite: true,
									},
								}
							: {}),
						STORAGE_RUNNER: {
							className: 'StorageRunner',
							scriptName: name,
							useSQLite: true,
						},
					},
				},
				{
					name,
					modulesRoot: directory,
					modules,
					compatibilityDate: '2026-10-01',
					compatibilityFlags: flags,
					durableObjects: {
						...limiter,
						STORAGE_RUNNER: { className: 'StorageRunner', useSQLite: true },
					},
				},
			],
		}),
	)
	try {
		await mf.ready
		const ready = performance.now()
		const read = async () => {
			const r = await mf.dispatchFetch('https://local.test/')
			assert.equal(r.status, 200)
			return await r.json()
		}
		const first = await read()
		const cold = performance.now()
		assert.deepEqual(first, { key: 'key', value: null })
		const write = await mf.dispatchFetch('https://local.test/', {
			method: 'POST',
		})
		assert.equal(write.status, 200)
		assert.deepEqual(await write.json(), {
			other: { key: 'key', value: null },
			leases: state ? [1, 0] : [],
		})
		const beforeWarm = performance.now()
		assert.deepEqual(await read(), { key: 'key', value: 'stored' })
		return {
			name,
			bytes,
			ready: ready - started,
			first: cold - ready,
			total: cold - started,
			warm: performance.now() - beforeWarm,
		}
	} finally {
		await mf.dispose()
	}
}
const variants = [
	[
		'runtime',
		'packages/runtime-worker/.wrangler/runtime-dry-run',
		'runtime-worker.js',
	],
	['state', 'packages/app-state-worker/.wrangler/state', 'app-state-worker.js'],
] as const
for (let i = 0; i < 5; i++)
	for (const [name, dir, main] of i % 2 ? [...variants].reverse() : variants)
		console.log(JSON.stringify(await sample(name, path.resolve(dir), main)))
