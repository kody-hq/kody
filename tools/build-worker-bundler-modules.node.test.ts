import { readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { embeddedTypescriptLibMapSource } from './embedded-typescript-libs.mjs'
import { esbuildMessageSchedulerKey } from '../packages/worker/src/package-runtime/esbuild-message-batching.ts'
import {
	ensureWorkerBundlerModules,
	leftoverSrcGeneratedBundlerNames,
	routeEsbuildMessageHopThroughScheduler,
	workerBundlerGeneratedDir,
	workerBundlerWranglerDir,
} from './build-worker-bundler-modules.ts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const leftoverSrcGeneratedDir = path.join(
	repoRoot,
	'packages/worker/src/generated',
)

async function pathExists(filePath: string) {
	try {
		await stat(filePath)
		return true
	} catch {
		return false
	}
}

test('both compiler builds fail closed when the upstream pin or loader changes', async () => {
	const source = await readFile(
		path.join(
			repoRoot,
			'packages/worker/node_modules/@cloudflare/worker-bundler/dist/typescript.js',
		),
		'utf8',
	)
	for (const compressed of [false, true]) {
		expect(() =>
			embeddedTypescriptLibMapSource('changed loader', compressed),
		).toThrow('createDefaultTypeScriptLibMap')
		const mismatch = source.replace(
			/(async function createDefaultTypeScriptLibMap\(\)[\s\S]*?version: ")[^"]+/,
			'$10.0.0',
		)
		expect(() => embeddedTypescriptLibMapSource(mismatch, compressed)).toThrow(
			'Set the root devDependency',
		)
	}
})

test('the bundler module routes esbuild message hops and build starts through the scheduler the Worker installs', async () => {
	const hop = 'postMessage: (data) => setTimeout(() => {'
	const buildStart =
		'function buildOrContextImpl(callName, buildKey, sendRequest, sendResponse, refs, streamIn, requestCallbacks, options, isTTY, defaultWD, callback) {'
	const scheduler = `globalThis[Symbol.for("${esbuildMessageSchedulerKey}")]`
	const routed = routeEsbuildMessageHopThroughScheduler(
		`${buildStart} build() } worker = { ${hop} deliver(data) }) }; after`,
	)
	expect(routed).toBe(
		`${buildStart}
  if (${scheduler}) [sendRequest, sendResponse] = ${scheduler}.sendsForBuild(options, sendRequest, sendResponse); build() } worker = { postMessage: (data) => (${scheduler}?.schedule ?? setTimeout)(() => { deliver(data) }) }; after`,
	)
	// An esbuild-wasm whose hop or build start changed fails the build; it
	// is not skipped.
	expect(() =>
		routeEsbuildMessageHopThroughScheduler(
			`${buildStart} postMessage: (data) => later()`,
		),
	).toThrow('Expected one message hop')
	expect(() =>
		routeEsbuildMessageHopThroughScheduler(`${buildStart}${hop}${hop}`),
	).toThrow('found 2')
	expect(() => routeEsbuildMessageHopThroughScheduler(hop)).toThrow(
		'Expected one build start',
	)
	expect(() =>
		routeEsbuildMessageHopThroughScheduler(`${buildStart}${buildStart}${hop}`),
	).toThrow('found 2')

	await ensureWorkerBundlerModules()
	const bundler = await readFile(
		path.join(workerBundlerGeneratedDir, 'worker-bundler.mjs'),
		'utf8',
	)
	// One hop, and with no scheduler installed it is still `setTimeout`.
	expect(bundler.split(`(${scheduler}?.schedule??setTimeout)(`)).toHaveLength(2)
	// One build start, which leaves the send functions alone with no scheduler.
	expect(bundler.split(`${scheduler}.sendsForBuild(`)).toHaveLength(2)
})

test('ensureWorkerBundlerModules writes bundler artifacts outside the src watch root', async () => {
	await ensureWorkerBundlerModules()
	const engine = await readFile(
		path.join(workerBundlerGeneratedDir, 'workbook-engine.mjs'),
		'utf8',
	)
	expect(engine).not.toMatch(/[\u0100-\uffff]/)

	for (const name of [
		'worker-bundler.mjs',
		'worker-bundler-typescript.mjs',
		'workbook-engine.mjs',
		'oauth-provider.mjs',
		'local-execute-runtime-support.mjs',
		'isomorphic-git.mjs',
		'postal-mime.mjs',
		'codemode-normalize.mjs',
		'module-source-parser.mjs',
		'disposable-email-domains.mjs',
		'esbuild.wasm',
		'worker-bundler.stamp.json',
	] as const) {
		expect(await pathExists(path.join(workerBundlerGeneratedDir, name))).toBe(
			true,
		)
	}
	expect(
		await pathExists(
			path.join(workerBundlerGeneratedDir, 'package-app-remix.mjs'),
		),
	).toBe(false)
	for (const name of [
		'worker-bundler.mjs',
		'worker-bundler-typescript.mjs',
		'workbook-engine.mjs',
		'oauth-provider.mjs',
		'local-execute-runtime-support.mjs',
		'isomorphic-git.mjs',
		'postal-mime.mjs',
		'codemode-normalize.mjs',
		'module-source-parser.mjs',
		'disposable-email-domains.mjs',
		'esbuild.wasm',
	] as const) {
		expect(await pathExists(path.join(workerBundlerWranglerDir, name))).toBe(
			true,
		)
	}
	expect(
		await pathExists(
			path.join(workerBundlerWranglerDir, 'package-app-remix.mjs'),
		),
	).toBe(false)

	const generatedWasm = await readFile(
		path.join(workerBundlerGeneratedDir, 'esbuild.wasm'),
	)
	const wranglerWasm = await readFile(
		path.join(workerBundlerWranglerDir, 'esbuild.wasm'),
	)
	expect(generatedWasm.equals(wranglerWasm)).toBe(true)
})

test('isomorphic-git additional module polyfills Buffer instead of requiring node:buffer', async () => {
	await ensureWorkerBundlerModules()
	const source = await readFile(
		path.join(workerBundlerGeneratedDir, 'isomorphic-git.mjs'),
		'utf8',
	)
	expect(source).not.toContain('node:buffer')
	expect(source).toContain('node:crypto')
	expect(source).not.toMatch(/require\(["']node:buffer["']\)/)
})

test('ensureWorkerBundlerModules removes leftover src/generated bundler artifacts', async () => {
	await ensureWorkerBundlerModules()
	const leftoverWasm = path.join(leftoverSrcGeneratedDir, 'esbuild.wasm')
	await writeFile(leftoverWasm, 'leftover-wasm')
	for (const name of leftoverSrcGeneratedBundlerNames) {
		if (name === 'esbuild.wasm') continue
		await writeFile(path.join(leftoverSrcGeneratedDir, name), 'leftover')
	}

	await ensureWorkerBundlerModules()

	for (const name of leftoverSrcGeneratedBundlerNames) {
		expect(await pathExists(path.join(leftoverSrcGeneratedDir, name))).toBe(
			false,
		)
	}
	expect(
		await pathExists(path.join(leftoverSrcGeneratedDir, 'guide-catalog.mjs')),
	).toBe(true)
})
