import { bundledWasmModulePath } from '@kody-internal/shared/wasm-bundle-plugin.ts'
import {
	assertWorkerModulesWasmAllowed,
	buildPackageWasmR2Key,
	readPackageWasmObject,
	writeWasmModuleRecord,
	type WasmModuleRecords,
} from './package-wasm-modules.ts'
import type { RuntimeBundle } from './runtime-bundle-types.ts'

const maxInlineSourceLength = 1024 * 1024

export async function stageClientBundleForRpc(env: Env, bundle: RuntimeBundle) {
	const { mainModule, modules } = bundle
	const source = modules[mainModule]
	if (typeof source !== 'string')
		throw new Error('Missing client bundle JavaScript.')
	const records: WasmModuleRecords = {}
	const wasmSha256s: Array<string> = []
	for (const [path, module] of Object.entries(modules)) {
		if (path === mainModule) continue
		if (typeof module === 'string' || !module.wasm)
			throw new Error('Unexpected module in client bundle.')
		if (!env.PACKAGE_WASM || !env.BUNDLE_ARTIFACTS_KV)
			throw new Error('Missing private compute Wasm policy bindings')
		const { sha256 } = await writeWasmModuleRecord({
			env,
			bytes: module.wasm,
			records,
			forceR2: true,
		})
		if (path !== bundledWasmModulePath(sha256))
			throw new Error('Invalid client Wasm module path.')
		wasmSha256s.push(sha256)
	}
	return {
		mainModule,
		source:
			source.length <= maxInlineSourceLength
				? source
				: new Response(source).body!,
		wasmSha256s,
	}
}

export async function readClientBundleFromRpc(
	env: Env | undefined,
	reply: Awaited<ReturnType<typeof stageClientBundleForRpc>>,
): Promise<RuntimeBundle> {
	const { mainModule, source, wasmSha256s } = reply
	if (
		wasmSha256s.length > 0 &&
		(!env?.PACKAGE_WASM || !env.BUNDLE_ARTIFACTS_KV)
	)
		throw new Error('Missing package Wasm bindings for client bundle.')
	const modules: RuntimeBundle['modules'] = {
		[mainModule]:
			typeof source === 'string' ? source : await new Response(source).text(),
	}
	if (env && wasmSha256s.length > 0) {
		for (const sha256 of wasmSha256s) {
			if (!/^[0-9a-f]{64}$/.test(sha256))
				throw new Error('Invalid client Wasm hash.')
			modules[bundledWasmModulePath(sha256)] = {}
		}
		await assertWorkerModulesWasmAllowed(env, modules)
		await Promise.all(
			wasmSha256s.map(async (sha256) => {
				modules[bundledWasmModulePath(sha256)] = {
					wasm: await readPackageWasmObject({
						env,
						key: buildPackageWasmR2Key(sha256),
						sha256,
					}),
				}
			}),
		)
	}
	return { mainModule, modules, dependencies: [] }
}
