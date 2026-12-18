#!/usr/bin/env node
import { build } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { buildOrgHost } from './build-org-host.ts'
import assert from 'node:assert/strict'
const source = await buildOrgHost()
const built = await build({
	stdin: {
		resolveDir: process.cwd(),
		contents: `
import {proxyOrgHost} from './packages/worker/src/org-host/loader.ts'
export default {async fetch(request,env){
 const url=new URL(request.url)
 const org=url.pathname
 const host=await proxyOrgHost(env.LOADER,org)
 const response=await host.redact(new Response(request.body,{status:201,headers:{'x-secret':'test-private-123'}}),['test-private-123'])
 return await host.serialize(response) ?? Response.json({result:null})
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
		inspectorPort: 0,
		workers: [
			{
				name: 'parent',
				modules: true,
				compatibilityDate: '2026-10-01',
				compatibilityFlags: ['nodejs_compat'],
				script: built.outputFiles[0]!.text,
				workerLoaders: { LOADER: {} },
			},
		],
	}),
)
try {
	const run = async (org: string, body = 'test-private-123') => {
		const start = performance.now()
		const r = await mf.dispatchFetch('https://test.local/' + org, {
			method: 'POST',
			body,
		})
		assert.equal(
			r.status,
			200,
			await r
				.clone()
				.text()
				.then((t) => t.slice(0, 200)),
		)
		const { result } = (await r.json()) as {
			result: {
				status: number
				headers: Record<string, string>
				bodyBase64: string
			} | null
		}
		if (result) {
			assert.equal(result.status, 201)
			assert.equal(result.headers['x-secret'], '[REDACTED SECRET]')
			assert.equal(
				atob(result.bodyBase64),
				body.replaceAll('test-private-123', '[REDACTED SECRET]'),
			)
		} else assert.ok(body.length > 4 * 1024 * 1024)
		return performance.now() - start
	}
	console.log('worker bytes', Buffer.byteLength(source))
	await run('warmup')

	const url = await mf.getInspectorURL()
	url.protocol = 'http:'
	const list = async () =>
		(
			(await (await fetch(new URL('/json/list', url))).json()) as Array<{
				id: string
				webSocketDebuggerUrl: string
			}>
		).filter((t) => t.id.startsWith('LOADER:platform-'))
	const targets = await list()
	assert.equal(targets.length, 1)
	const socket = new WebSocket(targets[0]!.webSocketDebuggerUrl)
	await new Promise((resolve, reject) => {
		socket.onopen = resolve
		socket.onerror = reject
	})
	async function heap() {
		const result = await new Promise((resolve, reject) => {
			socket.onmessage = (e) => {
				const message = JSON.parse(String(e.data))
				if (message.id === 1) resolve(message)
			}
			socket.onerror = reject
			socket.send(JSON.stringify({ id: 1, method: 'Runtime.getHeapUsage' }))
		})
		console.log(result)
	}
	await heap()
	await run('warmup', 'x'.repeat(4194304))
	await heap()
	socket.close()
	await run('second')
	await run('second', 'x'.repeat(4194305))
	assert.equal((await list()).length, 2)
	const cold = [],
		warm = []
	for (let i = 0; i < 15; i++) {
		cold.push(await run('org' + i))
		warm.push(await run('org' + i))
	}
	console.log(
		'median ms, cold and warm',
		cold.sort((a, b) => a - b)[7],
		warm.sort((a, b) => a - b)[7],
	)
} finally {
	await mf.dispose()
}
