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
 const ids = [], bindings = [], points = []
 const analytics = { writeDataPoint(point) { points.push(point) } }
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
 const a = await proxyOrgHost(loader,'org-a',analytics)
 const b = await proxyOrgHost(loader,'org-b',analytics)
 const again = await proxyOrgHost(loader,'org-a')
 const [selection,missing,issues,params,special]=await Promise.all([
 a.selectMcpTool([{name:'home',tools:['one','two']}],'home','two'),
 b.selectMcpTool([{name:'home',tools:['z','a']}],'home','two'),
 a.inspectBatchQueries(["select ';'",'commit','select 1; delete from t']),
 b.inspectWorkflowParams({greeting:'☀'}),
 a.inspectWorkflowParams({n:-0})
 ])
 if(selection.toolIndex!==1||missing.toolIndex!==-1||missing.available.join()!=='a,z')throw Error('wrong tool')
 if(issues[0]!==null||!issues[1]||!issues[2])throw Error('wrong SQL validation')
 if(params.bytes!==new TextEncoder().encode(JSON.stringify({greeting:'☀'})).length||params.needsNormalization||!special.needsNormalization)throw Error('wrong params')
 const result = async (host, value) => {
   const input = new Response('binary:'+value,{status:201,headers:{'x-secret':value}})
   const response = await host.redact(input,[value])
   return (await (await host.serialize(response)).json()).result
 }
 const jsonRule = { equals: { ok: false }, field: 'error', values: ['invalid_auth'] }
 for(const payload of ['not json',JSON.stringify({ok:false,error:'rate_limited'}),JSON.stringify({ok:true,data:'x'.repeat(1024*1024)})]){
 const inspected=await a.inspectJsonAuthFailure(new Response(payload), jsonRule)
 if(inspected.authFailure || await inspected.response.text()!==payload)throw Error('response changed')
 }
 const one = await result(a,'alpha-secret-123')
 const two = await result(b,'bravo-secret-234')
 const three = await result(again,'charlie-secret-345')
 // Emulate an erroneous cache hit that hands B the worker loaded for A.
 let denied = false
 try {await proxyOrgHost({get(){return first}}, 'org-b',analytics)} catch(error) {
   denied = error.message.includes('Org host identity mismatch')
 }
 return Response.json({ids,bindings,points,one,two,three,denied})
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
			points: Array<AnalyticsEngineDataPoint>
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
		expect(data.points).toContainEqual({
			indexes: ['identity'],
			blobs: ['org_host', 'identity', 'infra_error', 'identity_mismatch'],
			doubles: [1, expect.any(Number)],
		})
		expect(data.points).toContainEqual({
			indexes: ['inspectBatchQueries'],
			blobs: [
				'org_host',
				'inspectBatchQueries',
				'expected_control_flow',
				'validation',
			],
			doubles: [1, expect.any(Number)],
		})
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

test('origin owns retries while the org host inspects only responses', async () => {
	const source = await buildOrgHost()
	const built = await build({
		stdin: {
			resolveDir: process.cwd(),
			contents: `
import {createAuthenticatedFetch} from './packages/worker/src/mcp/execute-modules/kody-runtime-utils.ts'
import {proxyOrgHost} from './packages/worker/src/org-host/loader.ts'
export default {async fetch(request,env){
 const org=new URL(request.url).pathname
 const host=await proxyOrgHost(env.LOADER,org)
 const secret='private-fixture-'+org
 const mode=new URL(request.url).searchParams.get('mode')
 const failure=new Error('private failure')
 let sends=0
 let retry=false
 const send=async(req)=>{
 sends++
 if(mode==='denied')throw failure
 if(req.url!=='https://allowed.example/'+org.slice(1))throw Error('wrong upstream')
 if((mode==='json-rule'||mode==='disconnect')&&!retry)return Response.json({ok:false,error:'invalid_auth'})
 if(await req.text()!==org)throw Error('wrong body')
 if(!retry && org==='/alpha')throw new Error('Integration "example" does not have a stored access token.')
 if(!retry)return new Response('retry',{status:401})
 return host.redact(new Response('ok '+org+' '+secret),[secret])
 }
 const jsonRule = { equals: { ok: false }, field: 'error', values: ['invalid_auth'] }
 const provider={name:'example',authority:{readConfig:async()=>({name:'example',requiredHosts:['allowed.example']}),refresh:async()=>{if(mode==='refresh') throw failure;retry=true;return {ok:true,refreshed:true}}}}
 if(mode==='missing')provider.authority.readConfig=async()=>null
 if(mode==='json-rule'||mode==='disconnect')provider.authority.readConfig=async()=>({name:'example',requiredHosts:['allowed.example'],authFailureDetection:{json:jsonRule}})
 const url=mode==='blocked'?'https://forbidden.example'+org:'https://allowed.example'+org
 try {
 let inspections=0
 const run=await createAuthenticatedFetch(provider.authority,provider.name,{fetch:send,inspectJsonAuthFailure:async(...args)=>{
 if(retry || args.length!==2 || !(args[0] instanceof Response))throw Error('unexpected host authority')
 inspections++
 if(mode==='disconnect')throw failure
 return host.inspectJsonAuthFailure(...args)
 }})
 const response=await run(url,{method:'POST',body:org})
 if(sends!==2||!retry||inspections!==(mode==='json-rule'?1:0))throw Error('unexpected retry or inspection count')
 return await host.serialize(response)
 }catch(error){
 return Response.json({retry,identical:error===failure,sends,caller:error.name==='McpCallerError',blocked:error.message.includes('does not allow requests')})
 }
}}
`,
		},
		bundle: true,
		format: 'esm',
		platform: 'browser',
		external: ['cloudflare:workers', 'node:*'],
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
		const run = async (org: string) => {
			const response = await mf.dispatchFetch('https://test.local/' + org)
			expect(response.status).toBe(200)
			const { result } = (await response.json()) as {
				result: { bodyBase64: string }
			}
			expect(atob(result.bodyBase64)).toBe('ok /' + org + ' [REDACTED SECRET]')
		}
		await Promise.all(['alpha', 'bravo', 'alpha', 'bravo'].map(run))
		for (const mode of [
			'denied',
			'blocked',
			'missing',
			'refresh',
			'disconnect',
		]) {
			const r = await mf.dispatchFetch('https://test.local/alpha?mode=' + mode)
			expect(await r.json()).toEqual({
				retry: false,
				identical: ['denied', 'refresh', 'disconnect'].includes(mode),
				sends: ['blocked', 'missing'].includes(mode) ? 0 : 1,
				caller: mode === 'missing',
				blocked: mode === 'blocked',
			})
		}
		const jsonRuleResult = await mf.dispatchFetch(
			'https://test.local/bravo?mode=json-rule',
		)
		expect(await jsonRuleResult.json()).toMatchObject({
			result: { bodyBase64: btoa('ok /bravo [REDACTED SECRET]') },
		})
	} finally {
		await mf.dispose()
	}
})
