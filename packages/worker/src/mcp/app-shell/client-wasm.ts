import {
	bundledWasmModulePath,
	clientWasmAssetDirectory,
} from '@kody-internal/shared/wasm-bundle-plugin.ts'
import { loadPackageWasmDeniedSha256s } from '#worker/package-runtime/package-wasm-denylist.ts'

const clientWasmAssetPattern = new RegExp(
	`^${clientWasmAssetDirectory}/([0-9a-f]{64})\\.wasm$`,
)

/**
 * Bytes of a WebAssembly file an MCP app client imports with `?url`
 * (`wasm/<sha256>.wasm` beside the client module). Null when the path is not
 * such a file, the bundle does not carry it, or its hash is denied.
 */
export async function readMcpAppClientWasm(input: {
	env: Env
	modules: Record<string, unknown> | undefined
	modulePath: string
}) {
	const sha256 = clientWasmAssetPattern.exec(input.modulePath)?.[1]
	if (!sha256 || !input.modules) return null
	const module = input.modules[bundledWasmModulePath(sha256)]
	if (
		module === null ||
		typeof module !== 'object' ||
		(module as { wasm?: unknown }).wasm === undefined
	) {
		return null
	}
	const denied = await loadPackageWasmDeniedSha256s(input.env)
	if (denied.has(sha256)) return null
	return new Uint8Array((module as { wasm: ArrayBuffer }).wasm)
}
