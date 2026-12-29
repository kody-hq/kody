import { expect, test, vi } from 'vitest'
import { bundledWasmModulePath } from '@kody-internal/shared/wasm-bundle-plugin.ts'

const wasmHash = 'a'.repeat(64)
const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d]).buffer

const mocks = vi.hoisted(() => ({
	loadPublishedBundleArtifactByIdentity: vi.fn(),
	loadPackageWasmDeniedSha256s: vi.fn(),
}))

vi.mock('#worker/package-runtime/published-bundle-artifacts.ts', () => ({
	loadPublishedBundleArtifactByIdentity:
		mocks.loadPublishedBundleArtifactByIdentity,
}))

vi.mock('#worker/package-runtime/package-wasm-denylist.ts', () => ({
	loadPackageWasmDeniedSha256s: mocks.loadPackageWasmDeniedSha256s,
}))

import {
	createMcpAppClientModuleHandler,
	createMcpAppClientToken,
} from './client-module.ts'

const env = { COOKIE_SECRET: 'x'.repeat(40) } as Env
const claims = {
	userId: 'org_1',
	sourceId: 'src_1',
	commit: 'abc123',
	artifactName: 'mcp:board',
	entryPoint: 'src/board.client.ts',
}

test('serves MCP app client JS and Wasm with private immutable caching and enforces Wasm denylist', async () => {
	mocks.loadPublishedBundleArtifactByIdentity.mockResolvedValue({
		artifact: {
			modules: {
				'board.client.js': 'export default function mount() {}',
				[bundledWasmModulePath(wasmHash)]: { wasm: wasmBytes },
			},
		},
	})
	mocks.loadPackageWasmDeniedSha256s.mockResolvedValue(new Set<string>())

	const token = await createMcpAppClientToken({ env, claims })
	const handler = createMcpAppClientModuleHandler(env)

	const jsRes = await handler({
		request: new Request(
			`https://kody.codes/mcp-app-client/${token}/board.client.js`,
		),
	})
	expect(jsRes.status).toBe(200)
	expect(jsRes.headers.get('Cache-Control')).toBe(
		'private, max-age=31536000, immutable',
	)

	const wasmRes = await handler({
		request: new Request(
			`https://kody.codes/mcp-app-client/${token}/wasm/${wasmHash}.wasm`,
		),
	})
	expect(wasmRes.status).toBe(200)
	expect(wasmRes.headers.get('Content-Type')).toBe('application/wasm')
	expect(wasmRes.headers.get('Cache-Control')).toBe(
		'private, max-age=31536000, immutable',
	)

	mocks.loadPackageWasmDeniedSha256s.mockResolvedValue(new Set([wasmHash]))
	const deniedRes = await handler({
		request: new Request(
			`https://kody.codes/mcp-app-client/${token}/wasm/${wasmHash}.wasm`,
		),
	})
	expect(deniedRes.status).toBe(404)
})
