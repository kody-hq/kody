import { build } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { expect, test } from 'vitest'
import { buildOrgHost } from './build-org-host.ts'

test('platform loader pins the authenticated org and transfers only the current response', async () => {
	const source = await buildOrgHost()
	const built = await build({
		stdin: {
			resolveDir: process.cwd(),
			contents: `
import {proxyOrgHost} from './packages/worker/src/org-host/loader.ts'
export default {async fetch(request,env){
 const ids = [], bindings = []
 let first
 const loader = {get(id, factory) {
   ids.push(id)
   const worker = env.LOADER.get(id, () => {
     const code = factory()
     bindings.push([code.env,code.globalOutbound,code.tails ?? null])
     return code
   })
   first ??= worker
   return worker
 }}
 const a = await proxyOrgHost(loader,'org-a')
 const b = await proxyOrgHost(loader,'org-b')
 const again = await proxyOrgHost(loader,'org-a')
 const result = async (host, value) => {
   const input = new Response('binary:'+value,{status:201,headers:{'x-secret':value}})
   const response = await host.redact(input,[value])
   return (await (await host.serialize(response)).json()).result
 }
 const one = await result(a,'alpha-secret-123')
 const two = await result(b,'bravo-secret-234')
 const three = await result(again,'charlie-secret-345')
 // Emulate an erroneous cache hit that hands B the worker loaded for A.
 const wrong = await proxyOrgHost({get(){return first}}, 'org-b')
 let denied = false
 try {await wrong.serialize(new Response('private'))} catch(error) {
   denied = error.message.includes('Org host identity mismatch')
 }
 return Response.json({ids,bindings,one,two,three,denied})
}}
`,
		},
		bundle: true,
		format: 'esm',
		platform: 'browser',
		external: ['node:*'],
		write: false,
		define: { __KODY_ORG_HOST_SOURCE__: JSON.stringify(source) },
	})
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			workers: [
				{
					name: 'parent',
					modules: true,
					compatibilityDate: '2026-10-01',
					compatibilityFlags: ['nodejs_compat'],
					script: built.outputFiles[0]!.text,
					workerLoaders: { LOADER: {} },
					bindings: { SECRET_STORE_KEY: 'private-fixture' },
					d1Databases: { APP_DB: 'private-db' },
				},
			],
		}),
	)
	try {
		const response = await mf.dispatchFetch('https://example.test/?org=org-b')
		const data = (await response.json()) as {
			ids: Array<string>
			bindings: Array<unknown>
			denied: boolean
			one: unknown
			two: unknown
			three: unknown
		}
		expect(data.ids[0]).toMatch(/^platform-kody-/)
		expect(data.ids[0]).toBe(data.ids[2])
		expect(data.ids[0]).not.toBe(data.ids[1])
		expect(data.bindings).toEqual([
			[{ orgId: 'org-a' }, null, null],
			[{ orgId: 'org-b' }, null, null],
		])
		expect(data.denied).toBe(true)
		for (const result of [data.one, data.two, data.three])
			expect(result).toEqual({
				status: 201,
				statusText: '',
				headers: {
					'content-type': 'text/plain;charset=UTF-8',
					'x-secret': '[REDACTED SECRET]',
				},
				bodyBase64: btoa('binary:[REDACTED SECRET]'),
			})
	} finally {
		await mf.dispose()
	}
})
