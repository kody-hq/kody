#!/usr/bin/env node
/**
 * Burst a hosted package app with the traffic shape that overloaded APP_DB on
 * 2026-12-20: real pages and images mixed with scanner probes, all at once.
 * Exits 1 when any request returns 5xx, so it can gate a deploy check.
 *
 *   node tools/app-burst-check.ts https://website--acme.kody.run \
 *     [--requests 300] [--concurrency 60] [--bursts 3] [--gap-ms 2000] \
 *     [--path /blog/ --path /images/a.jpg]
 *
 * Only point it at an app you own or have permission to load-test.
 */
import { parseArgs } from 'node:util'

const scannerPaths = [
	'/.env',
	'/.DS_Store',
	'/.git/config',
	'/v2/_catalog',
	'/@vite/env',
	'/wp-login.php',
	'/secure/ContactAdministrators!default.jspa',
	'/owa/auth/logon.aspx',
	'/server-status',
	'/actuator/env',
]
const defaultPagePaths = ['/', '/robots.txt', '/favicon.ico', '/404-probe']

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		requests: { type: 'string', default: '300' },
		concurrency: { type: 'string', default: '60' },
		bursts: { type: 'string', default: '3' },
		'gap-ms': { type: 'string', default: '2000' },
		path: { type: 'string', multiple: true },
		'scanner-share': { type: 'string', default: '0.5' },
	},
})

const target = positionals[0]
if (!target) {
	console.error('Usage: node tools/app-burst-check.ts <app-origin> [options]')
	process.exit(2)
}
const origin = new URL(target)
const requests = Number(values.requests)
const concurrency = Number(values.concurrency)
const bursts = Number(values.bursts)
const gapMs = Number(values['gap-ms'])
const scannerShare = Number(values['scanner-share'])
const pagePaths = values.path?.length ? values.path : defaultPagePaths
for (const [name, value, min] of [
	['requests', requests, 1],
	['concurrency', concurrency, 1],
	['bursts', bursts, 1],
	['gap-ms', gapMs, 0],
] as const) {
	if (!Number.isInteger(value) || value < min) {
		console.error(`--${name} must be an integer >= ${min}, got ${value}`)
		process.exit(2)
	}
}
if (!(scannerShare >= 0 && scannerShare <= 1)) {
	console.error(`--scanner-share must be between 0 and 1, got ${scannerShare}`)
	process.exit(2)
}

type Result = { path: string; status: number; ms: number; ray: string | null }

async function hit(path: string): Promise<Result> {
	const startedAt = performance.now()
	try {
		const response = await fetch(new URL(path, origin), {
			redirect: 'manual',
			headers: { 'User-Agent': 'kody-app-burst-check/1' },
		})
		await response.arrayBuffer()
		return {
			path,
			status: response.status,
			ms: performance.now() - startedAt,
			ray: response.headers.get('cf-ray'),
		}
	} catch {
		return { path, status: 0, ms: performance.now() - startedAt, ray: null }
	}
}

function pickPath(index: number) {
	const scanner = (index * 7919) % 1000 < scannerShare * 1000
	const list = scanner ? scannerPaths : pagePaths
	return list[index % list.length]!
}

async function burst(): Promise<Array<Result>> {
	const results: Array<Result> = []
	let next = 0
	await Promise.all(
		Array.from({ length: Math.min(concurrency, requests) }, async () => {
			while (next < requests) {
				const index = next++
				results.push(await hit(pickPath(index)))
			}
		}),
	)
	return results
}

function percentile(sorted: Array<number>, p: number) {
	if (!sorted.length) return 0
	return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!
}

let failed = 0
for (let round = 1; round <= bursts; round++) {
	const results = await burst()
	const byStatus = new Map<number, number>()
	for (const result of results)
		byStatus.set(result.status, (byStatus.get(result.status) ?? 0) + 1)
	const errors = results.filter((r) => r.status === 0 || r.status >= 500)
	failed += errors.length
	const latencies = results.map((r) => r.ms).sort((a, b) => a - b)
	console.log(
		`burst ${round}/${bursts}: ${results.length} requests, statuses ${JSON.stringify(Object.fromEntries(byStatus))}, p50 ${percentile(latencies, 0.5).toFixed(0)}ms p95 ${percentile(latencies, 0.95).toFixed(0)}ms`,
	)
	for (const error of errors.slice(0, 10))
		console.log(`  ${error.status || 'network'} ${error.path} ray=${error.ray}`)
	if (round < bursts) await new Promise((r) => setTimeout(r, gapMs))
}

if (failed > 0) {
	console.error(`FAIL: ${failed} request(s) returned 5xx or failed.`)
	process.exit(1)
}
console.log('OK: no 5xx across bursts.')
