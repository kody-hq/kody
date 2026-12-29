import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { capabilityProxyUrl } from './capability-proxy.js'
import { cliApiHeaders } from './client-telemetry.js'
import { parseJson, readRateLimit } from './rate-limit.js'
import { userCacheDir } from './workerd-binary.js'

/** A package-graph Wasm module before its bytes are loaded. */
export type PackageGraphWasmRef = {
	name: string
	sha256: string
	byteSize: number
	/** The bytes, when the graph carries them. */
	base64?: string
	/** Bearer grant for the bytes, when the graph does not carry them. */
	grant?: string
}

const localPackageWasmPath = 'v1/local-execute/package-wasm'

/** Not `Authorization`: execution contexts replace that with their signature. */
const packageWasmGrantHeader = 'kody-package-wasm-grant'

function sha256Hex(bytes: Uint8Array) {
	return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Bytes for each graph Wasm module: inline ones from the graph, the rest from
 * the owner-only on-disk cache or `GET /v1/local-execute/package-wasm/{sha256}`. Every
 * module is checked against its sha256 before it is used or cached.
 */
export async function loadPackageGraphWasm(input: {
	refs: ReadonlyArray<PackageGraphWasmRef>
	apiUrl: string
	fetchFn?: typeof fetch
	signal?: AbortSignal
	cacheDir?: string
}): Promise<Array<{ name: string; wasm: Uint8Array }>> {
	const cacheDir = join(input.cacheDir ?? userCacheDir(), 'wasm')
	const loaded = new Map<string, Promise<Uint8Array>>()
	const load = async (ref: PackageGraphWasmRef) => {
		if (ref.base64 !== undefined) {
			return checked(ref, new Uint8Array(Buffer.from(ref.base64, 'base64')))
		}
		const cachePath = join(cacheDir, `${ref.sha256}.wasm`)
		const cached = await readFile(cachePath).catch(() => null)
		if (cached && sha256Hex(cached) === ref.sha256)
			return new Uint8Array(cached)
		if (!ref.grant) {
			throw new Error(
				`Kody package-graph module ${JSON.stringify(ref.name)} has neither WebAssembly bytes nor a grant to fetch them.`,
			)
		}
		const url = capabilityProxyUrl(
			input.apiUrl,
			`${localPackageWasmPath}/${ref.sha256}`,
		)
		const response = await (input.fetchFn ?? fetch)(url, {
			signal: input.signal,
			redirect: 'error',
			headers: { ...cliApiHeaders(), [packageWasmGrantHeader]: ref.grant },
		})
		if (!response.ok) {
			const text = await response.text().catch(() => '')
			throw Object.assign(
				new Error(
					`Could not download WebAssembly module ${ref.sha256} (${response.status}): ${text}`,
				),
				{ rateLimit: readRateLimit(response, parseJson(text)) },
			)
		}
		const bytes = checked(ref, new Uint8Array(await response.arrayBuffer()))
		await mkdir(cacheDir, { recursive: true, mode: 0o700 })
		const temporary = `${cachePath}.${process.pid}.${Date.now()}.tmp`
		await writeFile(temporary, bytes, { mode: 0o600 })
		await rename(temporary, cachePath)
		return bytes
	}
	return await Promise.all(
		input.refs.map(async (ref) => {
			let pending = loaded.get(ref.sha256)
			if (!pending) {
				pending = load(ref)
				loaded.set(ref.sha256, pending)
			}
			return { name: ref.name, wasm: await pending }
		}),
	)
}

function checked(ref: PackageGraphWasmRef, bytes: Uint8Array) {
	if (bytes.byteLength !== ref.byteSize || sha256Hex(bytes) !== ref.sha256) {
		throw new Error(
			`WebAssembly module ${ref.sha256} for ${JSON.stringify(ref.name)} failed its integrity check.`,
		)
	}
	return bytes
}
